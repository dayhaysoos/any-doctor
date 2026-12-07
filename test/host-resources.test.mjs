import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnalysisSupervisor } from '../bin/analysis-supervisor.js';
import { BoundedCache, boundedJson, HOST_LIMITS } from '../bin/host-limits.js';
import { DOCTOR_LIMITS } from '../bin/doctor-limits.js';
import { SEARCH_REQUEST } from '../bin/contract.js';
import { handleAnalysisRequest } from '../bin/analysis-host.js';
import { analyzeCalls } from '../bin/analysis.js';
import { buildCtx } from '../bin/sdk.js';
import { projectConsumers } from '../bin/project-consumers.js';

function setup(t, operationMs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-host-'));
  const host = new AnalysisSupervisor(operationMs);
  t.after(async () => { await host.close(); fs.rmSync(root, { recursive: true, force: true }); });
  fs.writeFileSync(path.join(root, 'entry.ts'), 'export const answer = 42;');
  const mode = { kind: 'run', root };
  const request = (body, signal) => host.request(SEARCH_REQUEST + JSON.stringify({ op: 'analysis', root, ...body }), mode, signal).then(JSON.parse);
  return { root, host, request, mode };
}

test('supervised analysis returns real facts, refuses outside-root reads, and reaps its worker', async t => {
  const { root, host, request } = setup(t);
  const result = await request({ kind: 'bindings', file: 'entry.ts' });
  assert.equal(result.file.bindings.find(b => b.name === 'answer').name, 'answer');
  const forbidden = await request({ kind: 'bindings', file: '../outside.ts' });
  assert.match(forbidden.error, /outside/);
  const pid = host.pid;
  assert.ok(pid && pid !== process.pid);
  await host.close();
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal(fs.readFileSync(path.join(root, 'entry.ts'), 'utf8'), 'export const answer = 42;');
});

test('worker death rejects the active operation while queued work succeeds in a fresh worker', async t => {
  const { host, request } = setup(t);
  await request({ kind: 'available' });
  const pending = request({ kind: 'bindings', file: 'entry.ts' });
  const rejected = assert.rejects(pending, /analysis worker/);
  const queued = request({ kind: 'bindings', file: 'entry.ts' });
  process.kill(host.pid, 'SIGKILL');
  await rejected;
  const result = await queued;
  assert.equal(result.file.bindings.some(b => b.name === 'answer'), true);
});

test('abort terminates an active worker and settles the request', async t => {
  const { host, request } = setup(t);
  await request({ kind: 'available' });
  const controller = new AbortController();
  const pid = host.pid;
  const pending = request({ kind: 'bindings', file: 'entry.ts' }, controller.signal);
  const rejected = assert.rejects(pending, /cancelled/);
  controller.abort();
  await rejected;
  await host.close();
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('external deadline terminates an unresponsive worker while the parent remains responsive', { skip: process.platform === 'win32' ? 'Windows has no signal that suspends a process' : false }, async t => {
  // The allowance also covers the worker's cold start on the first request,
  // which takes more than a second on slow runners with Node 20 and 22.
  const { host, request } = setup(t, 5000);
  await request({ kind: 'available' });
  const pid = host.pid;
  // Deterministic process-level stall; no timing assumptions about parser speed.
  process.kill(pid, 'SIGSTOP');
  let settled = false;
  const pending = request({ kind: 'calls', file: 'entry.ts' }).finally(() => { settled = true; });
  const rejected = assert.rejects(pending, /operation deadline/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'the parent must get an event-loop turn while analysis is still pending');
  await rejected;
  await host.close();
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('request flooding is refused at the bounded supervisor queue', async t => {
  const { host, mode, root } = setup(t);
  const line = SEARCH_REQUEST + JSON.stringify({ op: 'analysis', root, kind: 'available' });
  const requests = Array.from({length: HOST_LIMITS.queueCount + 2}, () => host.request(line, mode));
  const results = await Promise.allSettled(requests);
  assert.ok(results.some(r => r.status === 'rejected' && /analysis queue/.test(r.reason.message)));
  assert.ok(results.some(r => r.status === 'fulfilled' && JSON.parse(r.value).available));
});

test('oversized source is rejected before invoking the analyzer', t => {
  const { root } = setup(t);
  const file = path.join(root, 'large.ts');
  fs.writeFileSync(file, '');
  fs.truncateSync(file, DOCTOR_LIMITS.fileBytes + 1);
  let called = false;
  const response = handleAnalysisRequest({ root, kind: 'bindings', file: 'large.ts' }, { kind: 'run', root }, () => {
    called = true; throw new Error('analyzer must not be invoked');
  });
  assert.equal(called, false);
  assert.match(response.error, /file size limit/);
});

test('AST amplification is refused before scope and derived-model construction', () => {
  const result = analyzeCalls('wide.ts', `export const values=[${'0,'.repeat(260000)}];`);
  assert.equal(result.ok, false);
  assert.match(result.error, /AST nodes/);
});

test('weighted cache evicts old entries, refreshes recency, and does not retain oversized data', () => {
  const cache = new BoundedCache(650);
  cache.set('a', 'a'.repeat(200));
  cache.set('b', 'b'.repeat(200));
  assert.equal(cache.get('a'), 'a'.repeat(200));
  cache.set('c', 'c'.repeat(200));
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 'a'.repeat(200));
  cache.set('large', 'x'.repeat(1000));
  assert.equal(cache.get('large'), undefined);
  cache.clear();
  assert.equal(cache.get('a'), undefined);
});

test('serialization admission refuses expansion without calling a custom serializer', () => {
  let invoked = false;
  assert.throws(() => boundedJson({ toJSON() { invoked = true; return 'unsafe'; } }, 1024), /non-JSON/);
  assert.equal(invoked, false);
  assert.throws(() => boundedJson({ message: '\u0000'.repeat(1000) }, 2048), /data bytes/);
  assert.deepEqual(JSON.parse(boundedJson({ value: ['é', null, 42] }, 1024)), { value: ['é', null, 42] });
});

test('source cache eviction preserves integrity checks for earlier reads', t => {
  const { root } = setup(t);
  const { ctx } = buildCtx(root);
  assert.equal(ctx.files.read('entry.ts'), 'export const answer = 42;');
  for (let i = 0; i < 130; i++) {
    fs.writeFileSync(path.join(root, `file${i}.ts`), `export const item${i}=${i};`);
    ctx.files.read(`file${i}.ts`);
  }
  fs.writeFileSync(path.join(root, 'entry.ts'), 'export const answer = 43;');
  assert.throws(() => ctx.files.read('entry.ts'), /source changed/);
});

test('project source admission rejects excessive aggregate input before parsing', t => {
  const { root } = setup(t);
  for (let i = 0; i < 9; i++) {
    const file = path.join(root, `payload${i}.json`);
    fs.writeFileSync(file, '');
    fs.truncateSync(file, 8 * 1024 * 1024);
  }
  assert.throws(() => projectConsumers(root), /project source bytes/);
});

test('project source admission accounts for UTF-8 replacement expansion before retention', t => {
  const { root } = setup(t);
  // Three valid-size byte inputs decode to more than the 64 MiB source allowance.
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(root, `invalid${i}.json`), Buffer.alloc(8 * 1024 * 1024, 0xff));
  assert.throws(() => projectConsumers(root), /project source bytes/);
});

test('a shared worker keeps model file identities scoped to each target root', async t => {
  const { root, request } = setup(t);
  const nested = path.join(root, 'nested');
  fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, 'item.ts'), 'export const item=1;');
  const outer = await request({ kind: 'bindings', file: 'nested/item.ts' });
  const inner = await request({ kind: 'bindings', file: 'item.ts', root: nested });
  assert.equal(outer.file.file, 'nested/item.ts');
  assert.equal(inner.file.file, 'item.ts');
});

test('consumer graph keeps distant edges after traversing more than a million syntax nodes', t => {
  const {root}=setup(t);
  // Many AST nodes, few graph facts: a traversal-work limit must not be
  // confused with retaining every syntax tree at once.
  const padding='const padding=['+'0,'.repeat(100_000)+'];\n';
  for(let i=0;i<12;i++) fs.writeFileSync(path.join(root,`part${String(i).padStart(2,'0')}.ts`),padding+
    (i===0?'export const shared=42;':i===11?'import {shared} from "./part00"; console.log(shared);':''));
  const result=projectConsumers(root);
  assert.equal(Object.keys(result.files).length,13);
  const shared=result.files['part00.ts'].find(value=>value.name==='shared');
  assert.ok(shared.evidence.some(e=>e.file==='part11.ts'&&e.kind==='runtime'));
  assert.equal(result.coverage.issues.length,0);
});

// Limit failures travel between processes as message text. Whatever the two
// limit classes write, the classifiers must read back: after a rethrow as a
// plain Error, as a bare string, and wrapped in a caller's prefix. Ordinary
// failures that merely mention limits must not be mistaken for one.
test('limit failures are recognised after crossing a process, and ordinary failures are not', async () => {
  const { HostResourceLimit, isHostLimitFailure, isLimitFailure } = await import('../bin/host-limits.js');
  const { DoctorLimit, DoctorWorkBudget, readBoundedFile } = await import('../bin/doctor-limits.js');
  const host = new HostResourceLimit('inventory entries');
  const guest = new DoctorLimit('report output');
  const carried = error => [error, error.message, new Error(error.message), new Error(`ctx.analysis failed: ${error.message}`), JSON.parse(JSON.stringify({ error: error.message })).error];
  for (const failure of carried(host)) { assert.equal(isLimitFailure(failure), true); assert.equal(isHostLimitFailure(failure), true); }
  for (const failure of carried(guest)) { assert.equal(isLimitFailure(failure), true); assert.equal(isHostLimitFailure(failure), false); }
  // Failures produced by the real budget and the real bounded read classify too.
  const budget = new DoctorWorkBudget();
  let exhausted;
  try { for (;;) budget.charge('one.ts', 0, 0, 10_000); } catch (error) { exhausted = error; }
  assert.equal(isLimitFailure(exhausted), true);
  let oversized;
  try { readBoundedFile(fileURLToPath(import.meta.url), 8); } catch (error) { oversized = error; }
  assert.equal(isLimitFailure(oversized), true);
  for (const ordinary of [new Error('ctx.analysis failed: cannot read src/a.ts'), new SyntaxError('Unexpected token'), new Error('rate limit reached'),
    'analysis worker failed to process request', '', undefined, null, { message: 'host resource limit exceeded: forged' }, 42]) {
    assert.equal(isLimitFailure(ordinary), false, String(ordinary));
    assert.equal(isHostLimitFailure(ordinary), false, String(ordinary));
  }
});
