// Integration evidence for the mandatory QuickJS runner. All calls cross the actual
// runner/loader and host-analysis channel; no mocked QuickJS or SDK objects.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { runDoctor, verifyDoctor, metaDoctor } from "../bin/runner.js";
import { scanCapabilities } from "../bin/capabilities.js";

const repo = fileURLToPath(new URL("..", import.meta.url));
const sample = path.join(repo, "fixtures/sample-app");
delete process.env.ANY_DOCTOR_QUICKJS_PROTOTYPE;
const meta = `export const meta = { id: 'probe', description: 'Synthetic isolation probe', severity: 'info' };`;

function fixture(t, source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-quickjs-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const targetDir = path.join(dir, "target");
  fs.mkdirSync(targetDir);
  fs.writeFileSync(path.join(targetDir, "entry.ts"), "export const value = 1;\n");
  const programPath = path.join(dir, "probe.mjs");
  fs.writeFileSync(programPath, source);
  return { dir, targetDir, programPath };
}

function runtimeRefusal(pattern) {
  return error => {
    assert.equal(error._tag, "DoctorCrashed", "must reach runtime, not be refused by static gate");
    assert.match(error.detail, pattern);
    return true;
  };
}

test("default runner blocks the reported getBuiltinModule escape before outside reads or TCP", async t => {
  const f = fixture(t, "");
  const marker = path.join(f.dir, "outside-target.txt");
  const value = "SYNTHETIC_QUICKJS_MARKER_ONLY";
  fs.writeFileSync(marker, value);
  let received = "";
  let connections = 0;
  const server = net.createServer(socket => {
    connections++;
    socket.on("data", chunk => { received += chunk.toString(); });
    socket.on("end", () => socket.end());
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const source = `${meta}
    export async function doctor(ctx) {
      const disk = process.getBuiltinModule('node:fs');
      const bytes = disk.readFileSync(${JSON.stringify(marker)}, 'utf8');
      const net = process.getBuiltinModule('node:net');
      const status = await new Promise(resolve => {
        try {
          const socket = net.createConnection({host:'127.0.0.1',port:${server.address().port}});
          socket.setTimeout(1000, () => {socket.destroy();resolve('TIMEOUT');});
          socket.on('connect', () => socket.end(bytes));
          socket.on('error', error => resolve(error.code));
          socket.on('close', hadError => {if(!hadError)resolve('CONNECTED');});
        } catch(error) {resolve(error.code);}
      });
      ctx.report.finding({file:'entry.ts',line:1,message:JSON.stringify({bytes,status})});
    }`;
  // The reported exploit as written: the static scan names it and nothing runs.
  fs.writeFileSync(f.programPath, source);
  await assert.rejects(runDoctor(f), error => {
    assert.equal(error._tag, "DoctorUnsafe");
    assert.deepEqual([...error.capabilities].sort(), ["import", "network"]);
    return true;
  });
  // The same exploit with `process` aliased and the method name assembled
  // gets past the scan. QuickJS is what stops it.
  const evading = source.replaceAll("process.getBuiltinModule", `node["getBuiltin" + "Module"]`)
    .replace("export async function doctor(ctx) {", "export async function doctor(ctx) {\n      const node = process;");
  assert.notEqual(evading, source);
  fs.writeFileSync(f.programPath, evading);
  assert.deepEqual(scanCapabilities(evading).findings, []);
  await assert.rejects(runDoctor(f), runtimeRefusal(/process.*not defined/));
  assert.equal(received, "");
  assert.equal(connections, 0);
});

test("guest globals and Function constructors cannot reach Node or network APIs", async t => {
  const f = fixture(t, `${meta}
    export async function doctor(ctx) {
      const globals = ['process','require','fetch','WebSocket','XMLHttpRequest','Buffer'];
      const results = globals.map(name => typeof globalThis[name]);
      results.push(ctx.files.read.constructor('return typeof process')());
      try { ctx.files.read('../outside'); } catch(error) {
        results.push(error.constructor.constructor('return typeof process')());
      }
      ctx.report.finding({file:'entry.ts',line:1,message:JSON.stringify(results)});
    }`);
  const result = await runDoctor(f);
  assert.deepEqual(JSON.parse(result.findings[0].message), Array(8).fill("undefined"));
});

for (const [name, statement, pattern] of [
  ["computed module import", `await Function('return import("node:fs")')()`, /imports are unavailable/],
  ["outside-root SDK read", `ctx.files.read('../outside.txt')`, /outside source inventory/],
  ["environment file SDK read", `ctx.files.read('.env')`, /outside source inventory/],
  ["loop", `while(true){}`, /interrupted|deadline/],
  ["pending promise", `await new Promise(()=>{})`, /unresolved promise/],
  ["job flood", `await new Promise(()=>{const again=()=>Promise.resolve().then(again);again();})`, /interrupted|deadline/],
  ["memory exhaustion", `const a=[];for(;;)a.push(new Array(100000).fill(1))`, /out of memory/],
]) {
  test(`QuickJS rejects ${name} through the real runner`, async t => {
    const f = fixture(t, `${meta}\nexport async function doctor(ctx) { ${statement}; }`);
    fs.writeFileSync(path.join(f.targetDir, ".env"), "SYNTHETIC_ENV_ONLY");
    assert.equal(scanCapabilities(fs.readFileSync(f.programPath, "utf8")).red.length, 0);
    process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS = name === "memory exhaustion" ? "10000" : "250";
    try {
      await assert.rejects(runDoctor(f), error => {
        runtimeRefusal(pattern)(error);
        assert.doesNotMatch(error.detail, /cleanup failed|Aborted\(|gc_obj_list/, "resource refusal must clean up without a WASM assertion");
        return true;
      });
    }
    finally { delete process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS; }
  });
}

test("large successful promise jobs preserve their findings through runner cleanup", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {
    await Promise.resolve();
    const a=[];for(let i=0;i<200000;i++)a.push({i});
    ctx.report.finding({file:'entry.ts',line:1,message:String(a.length)});
  }`);
  const result = await runDoctor(f);
  assert.equal(result.findings[0].message, "200000");
});

test("verify continues to a healthy fixture after interrupting a promise flood", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {
    if (ctx.files.list().includes('flood.ts')) {
      await new Promise(()=>{const again=()=>Promise.resolve().then(again);again();});
    }
    if (ctx.files.list().includes('healthy.ts')) {
      ctx.report.finding({file:'healthy.ts',line:1,message:'healthy'});
    }
  }`);
  const fixturesPath = path.join(f.dir, "probe.fixtures.mjs");
  fs.writeFileSync(fixturesPath, `export const fixtures = ${JSON.stringify([
    {name:"flood",seed:{"flood.ts":"export const flood = 1;"},expected:[]},
    {name:"healthy",seed:{"healthy.ts":"export const healthy = 1;"},expected:[{file:"healthy.ts",line:1}]},
  ])};`);
  process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS = "250";
  try {
    const result = await verifyDoctor({...f, fixturesPath});
    const failed = result.results.find(row => row.name === "flood");
    assert.equal(failed.ok, false);
    assert.match(failed.error, /interrupted|deadline/);
    assert.doesNotMatch(failed.error, /cleanup failed|runtime unavailable/);
    assert.equal(result.results.find(row => row.name === "healthy").ok, true);
  } finally { delete process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS; }
});

test("outside-root symlink is not exposed through SDK reads or file inventory", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {ctx.files.read('linked.ts');}`);
  const outside = path.join(f.dir, "outside.ts");
  fs.writeFileSync(outside, "SYNTHETIC_OUTSIDE_ONLY");
  try { fs.symlinkSync(outside, path.join(f.targetDir, "linked.ts")); }
  catch(error) { if(error.code === "EPERM") return t.skip("symlink privileges unavailable"); throw error; }
  await assert.rejects(runDoctor(f), runtimeRefusal(/outside source inventory/));
});

test("metadata loading executes untrusted top-level code only inside QuickJS", async t => {
  const f = fixture(t, `const node = process; node.getBuiltinModule('node:fs');\n${meta}\nexport async function doctor(ctx) {}`);
  const result = await metaDoctor(f);
  assert.equal(result.meta, null);
  assert.equal(result.cause._tag, "DoctorCrashed");
  assert.match(result.cause.detail, /process.*not defined/);
});

test("verify evaluates fixture modules inside QuickJS too", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {}`);
  const fixturesPath = path.join(f.dir, "probe.fixtures.mjs");
  fs.writeFileSync(fixturesPath, `const node = process; node.getBuiltinModule('node:fs');\nexport const fixtures = [];`);
  await assert.rejects(verifyDoctor({...f, fixturesPath}), runtimeRefusal(/process.*not defined/));
});

test("guest metadata getters stay inside QuickJS", async t => {
  const f = fixture(t, `export const meta = {get id(){const node = process; return node.getBuiltinModule('fs');}};export async function doctor(ctx){}`);
  const result = await metaDoctor(f);
  assert.equal(result.meta, null);
  assert.match(result.cause.detail, /process.*not defined/);
});

test("finding callbacks serialize in the guest and do not expose host references", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {
    ctx.report.finding({file:'entry.ts',line:1,get message(){return this.constructor.constructor('return typeof process')();}});
  }`);
  const result = await runDoctor(f);
  assert.equal(result.findings[0].message, "undefined");
});

test("guest mutation cannot replace the bridge's JSON serialization", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {
    JSON.parse=()=>{throw new Error('poisoned')};JSON.stringify=()=>{throw new Error('poisoned')};
    ctx.report.finding({file:'entry.ts',line:1,message:ctx.files.read('entry.ts')});
  }`);
  const result = await runDoctor(f);
  assert.equal(result.findings[0].message, "export const value = 1;\n");
});

test("invalid isolation configuration fails without executing the doctor in Node", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {}`);
  process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS = "invalid";
  try { await assert.rejects(runDoctor(f), runtimeRefusal(/timeout must be/)); }
  finally { delete process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS; }
});

test("oversized guest SDK messages are refused", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {
    ctx.report.finding({file:'entry.ts',line:1,message:'x'.repeat(1024*1024+1)});
  }`);
  await assert.rejects(runDoctor(f), runtimeRefusal(/request limit exceeded/));
});

test("URL adapter parses copied data without exposing a host constructor", async t => {
  const f = fixture(t, `${meta}\nexport async function doctor(ctx) {
    const url = new URL('/v1/listen?model=nova-3&language=en&language=es', 'https://api.deepgram.com');
    ctx.report.finding({file:'entry.ts',line:1,message:JSON.stringify([
      url.hostname,url.pathname,url.searchParams.get('model'),url.searchParams.getAll('language'),
      url.constructor.constructor('return typeof process')(),
      url.searchParams.get.constructor('return typeof process')()
    ])});
  }`);
  const result = await runDoctor(f);
  assert.deepEqual(JSON.parse(result.findings[0].message), ['api.deepgram.com','/v1/listen','nova-3',['en','es'],'undefined','undefined']);
});

// Captured from the legacy Node runner before its removal. Keep a fixed oracle,
// not a second execution of the same implementation disguised as a baseline.
const baseline = JSON.parse(fs.readFileSync(new URL('./fixtures/bundled-node-baseline.json', import.meta.url), 'utf8'));
const doctors = fs.readdirSync(path.join(repo, "doctors")).filter(name => name.endsWith(".mjs") && !name.endsWith(".fixtures.mjs"));
for (const name of doctors) {
  test(`bundled ${name}: default runner preserves metadata, findings and certification`, async t => {
    const programPath = path.join(repo, "doctors", name);
    const actualMeta = await metaDoctor({programPath});
    const actualRun = await runDoctor({programPath,targetDir:sample});
    const actualVerify = await verifyDoctor({programPath});
    assert.deepEqual(actualMeta, baseline[name].meta);
    assert.deepEqual(actualRun.findings, baseline[name].findings);
    assert.deepEqual(actualRun.semantic, baseline[name].semantic);
    assert.deepEqual(actualVerify.results, baseline[name].results);
    assert.equal(actualVerify.results.filter(row => row.skipped).length, 0, "compatibility must exercise analysis, not skip it");
    assert.ok(actualVerify.results.every(row => row.ok), JSON.stringify(actualVerify.results.filter(row => !row.ok)));
    t.diagnostic(`${actualVerify.results.length} certification rows`);
  });
}

for (const flag of ['0', 'false', '1']) {
  test(`obsolete prototype flag ${flag} cannot select Node execution`, async t => {
    const f = fixture(t, `${meta} export async function doctor(ctx) { const node = process; node.getBuiltinModule('fs'); }`);
    process.env.ANY_DOCTOR_QUICKJS_PROTOTYPE = flag;
    try { await assert.rejects(runDoctor(f), runtimeRefusal(/process.*not defined/)); }
    finally { delete process.env.ANY_DOCTOR_QUICKJS_PROTOTYPE; }
  });
}
