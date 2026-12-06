import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { runDoctor, verifyDoctor } from '../bin/runner.js';
import { handleAnalysisRequest } from '../bin/analysis-host.js';
import { analyzeCalls } from '../bin/analysis.js';
import { DoctorWorkBudget } from '../bin/doctor-limits.js';

const source = `fetch('/first');\nfunction local(fetch) { fetch('/shadowed'); }\nfetch('/last', {signal: AbortSignal.timeout(1000)});`;
function setup(t, body, text = source) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-batch-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const targetDir = path.join(dir, 'target'); fs.mkdirSync(targetDir);
  fs.writeFileSync(path.join(targetDir, 'entry.ts'), text);
  const programPath = path.join(dir, 'doctor.mjs');
  fs.writeFileSync(programPath, `export const meta={id:'batch',severity:'info',description:'Batch contract'};export async function doctor(ctx){${body}}`);
  return {dir, targetDir, programPath};
}
const ref = value => ({id:value.id,start:value.start,end:value.end});

test('real host batch preserves input order, shadowing and source-digest refusal', t => {
  const f = setup(t, '');
  const model = analyzeCalls('entry.ts', source); assert.equal(model.ok, true);
  const calls = model.file.structure.flow.values.filter(v => v.kind === 'call' && v.target?.root === 'fetch');
  assert.equal(calls.length, 3);
  const request = {kind:'semantic-batch', root:f.targetDir, file:'entry.ts', sourceDigest:createHash('sha256').update(source).digest('hex'),
    requests:[calls[2],calls[1],calls[0]].map(value=>({kind:'call-identity',expression:ref(value),query:{globals:['fetch']}}))};
  const response = handleAnalysisRequest(request, {kind:'run',root:f.targetDir});
  assert.deepEqual(response.batch.map(r=>r.semantic.status === 'known' ? r.semantic.value.matches : r.semantic.reason), [true,false,true]);
  fs.appendFileSync(path.join(f.targetDir,'entry.ts'), '\nfetch("changed");');
  const changed = handleAnalysisRequest(request, {kind:'run',root:f.targetDir});
  assert.deepEqual(changed.batch.map(r=>r.semantic.reason), ['source-changed','source-changed','source-changed']);
});

test('batched recipes report the exact unsafe call while preserving safe and shadowed calls', async t => {
  const f = setup(t, `const calls=ctx.analysis.calls('entry.ts').structure.flow.values.filter(v=>v.kind==='call'&&v.target?.root==='fetch');
    ctx.recipes.batch('entry.ts',calls.map(v=>({name:'required-or-recommended-option',expression:{id:v.id,start:v.start,end:v.end},
      query:{call:{globals:['fetch']},option:{option:'signal',sources:['RequestInit','Request']}},finding:{rule:'signal',message:'Keep this useful explanation.'}})));`);
  const result = await runDoctor(f);
  assert.deepEqual(result.findings.map(f=>({file:f.file,line:f.line,rule:f.rule,message:f.message})),
    [{file:'entry.ts',line:1,rule:'signal',message:'Keep this useful explanation.'}]);
});

for (const [name, body, pattern] of [
  ['oversized caught batch', `try{ctx.analysis.callIdentityBatch('entry.ts',Array.from({length:129},()=>({expression:{id:0,start:0,end:0},query:{globals:['fetch']}})))}catch{}`, /batch item limit/],
  ['batch per-operation accounting', `const rows=Array.from({length:128},()=>({expression:{id:0,start:0,end:1},query:{globals:['fetch']}}));for(let i=0;i<400;i++){try{ctx.analysis.callIdentityBatch('entry.ts',rows)}catch{}}`, /SDK call limit/],
  ['secret file', `ctx.analysis.callIdentityBatch('.env',[]);`, /outside source inventory/],
  ['recipe secret file', `ctx.recipes.batch('.env',[]);`, /outside source inventory/],
]) test(`real runner refuses ${name}`, async t => {
  const f=setup(t,body,'export const x=1;');
  fs.writeFileSync(path.join(f.targetDir,'.env'),'SYNTHETIC_BATCH_SECRET=never_return');
  await assert.rejects(runDoctor(f), e=>{assert.equal(e._tag,'DoctorCrashed');assert.match(e.detail,pattern);assert.doesNotMatch(e.detail,/never_return/);return true;});
});

test('work is charged across files without renewing spent per-file or scan allowances', () => {
  const work = new DoctorWorkBudget();
  // Eight distinct 128 MiB transfers fit the fixed whole-scan allowance.
  for(let i=0;i<8;i++) work.charge(`file${i}`,0,128*1024*1024,1);
  assert.throws(()=>work.charge('ninth',0,1,1),/response limit/);
  assert.throws(()=>work.charge('fresh',0,0,0),/response limit/);
  const repeated=new DoctorWorkBudget();
  repeated.charge('same',0,128*1024*1024,1);
  repeated.charge('other',0,1,1);
  assert.throws(()=>repeated.charge('same',0,1,1),/response limit/);
});

test('slow trusted host work is excluded, but guest loops and cumulative guest work still expire', t => {
  const f = setup(t,'');
  // Separate loader instances prevent sticky failures from contaminating cases.
  // Atomics.wait deliberately models a synchronous host response exceeding the
  // guest budget. This is a real-clock boundary test, not an Effect schedule.
  const harness = `
    import {loadSandboxedDoctor} from ${JSON.stringify(new URL('../bin/doctor-sandbox.js',import.meta.url).href)};
    import {buildCtx} from ${JSON.stringify(new URL('../bin/sdk.js',import.meta.url).href)};
    const {ctx,getFindings}=buildCtx(${JSON.stringify(f.targetDir)});
    ctx.files.read=()=>{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300);return 'host result';};
    const doctor=await loadSandboxedDoctor(${JSON.stringify(f.programPath)});
    await doctor.doctor(ctx);console.log(JSON.stringify(getFindings()));`;
  const execute = body => {
    fs.writeFileSync(f.programPath,`export const meta={id:'clock'};export async function doctor(ctx){${body}}`);
    return spawnSync(process.execPath,['--input-type=module','-e',harness],{encoding:'utf8',timeout:5000,env:{...process.env,ANY_DOCTOR_QUICKJS_TIMEOUT_MS:'100'}});
  };
  const success=execute(`ctx.report.finding({file:'entry.ts',line:1,message:ctx.files.read('entry.ts')});`);
  assert.equal(success.status,0,success.stderr);assert.equal(JSON.parse(success.stdout)[0].message,'host result');
  const looping=execute(`ctx.files.read('entry.ts');while(true){}`);
  assert.notEqual(looping.status,0);assert.match(looping.stderr,/interrupted|deadline/);
  const cumulative=execute(`for(let i=0;i<30;i++){const until=Date.now()+20;while(Date.now()<until){};ctx.files.read('entry.ts');}`);
  assert.notEqual(cumulative.status,0);assert.match(cumulative.stderr,/interrupted|deadline/);assert.equal(cumulative.error,undefined,'guest time must accumulate rather than reset per call');
});

test('caught batched recipe report floods cannot turn truncated findings into success', async t => {
  const f=setup(t,`const call=ctx.analysis.calls('entry.ts').structure.flow.values.find(v=>v.kind==='call');
    const rows=Array.from({length:128},()=>({name:'required-or-recommended-option',expression:{id:call.id,start:call.start,end:call.end},query:{call:{globals:['fetch']},option:{option:'signal',sources:['RequestInit','Request']}},finding:{rule:'signal'}}));
    for(let i=0;i<80;i++){try{ctx.recipes.batch('entry.ts',rows)}catch{}}`, `fetch('/x');`);
  await assert.rejects(runDoctor(f), e=>{assert.equal(e._tag,'DoctorCrashed');assert.match(e.detail,/report output/);return true;});
});


test('recipe output allowance persists across verification fixtures', async t => {
  const f=setup(t, `const call=ctx.analysis.calls('entry.ts').structure.flow.values.find(v=>v.kind==='call');
    const rows=Array.from({length:128},()=>({name:'required-or-recommended-option',expression:{id:call.id,start:call.start,end:call.end},query:{call:{globals:['fetch']},option:{option:'signal',sources:['RequestInit','Request']}},finding:{rule:'signal'}}));
    for(let i=0;i<47;i++){try{ctx.recipes.batch('entry.ts',rows)}catch{}}`, `fetch('/x');`);
  const fixturesPath=path.join(f.dir,'doctor.fixtures.mjs');
  fs.writeFileSync(fixturesPath,`export const fixtures=${JSON.stringify(['first','second'].map(name=>({name,seed:{'entry.ts':"fetch('/x');"},expected:[]})))};`);
  const result=await verifyDoctor({...f,fixturesPath});
  const first=result.results.find(row=>row.name==='first'), second=result.results.find(row=>row.name==='second');
  assert.ok(first && second);
  assert.equal(first.error,undefined,'first fixture completes with unexpected findings');
  assert.match(second.error,/report output limit/,'second fixture must not renew spent output allowance');
});
