import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { runDoctor, metaDoctor, verifyDoctor, collectLoaderOutput } from "../bin/runner.js";
import { createBoundedQuickJS } from "../bin/doctor-sandbox.js";
import { DOCTOR_LIMITS, quickjsEnvironment } from "../bin/doctor-limits.js";
import { SEARCH_REQUEST, SEARCH_RESULT } from "../bin/contract.js";

delete process.env.ANY_DOCTOR_QUICKJS_PROTOTYPE;
const meta = `export const meta={id:'limits',description:'Synthetic test',severity:'info'};`;
function fixture(t, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctor-limits-"));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const targetDir = path.join(dir, "target");
  fs.mkdirSync(targetDir);
  fs.writeFileSync(path.join(targetDir, "entry.ts"), "export const value=1;");
  const programPath = path.join(dir, "doctor.mjs");
  fs.writeFileSync(programPath, `${meta}\nexport async function doctor(ctx){${body}}`);
  return {dir, targetDir, programPath};
}
const refusal = pattern => error => {
  assert.equal(error._tag, "DoctorCrashed");
  assert.match(error.detail, pattern);
  return true;
};

test("WASM has a hard 128 MiB ceiling despite undercounted typed-array allocations", async () => {
  const {module, memory} = await createBoundedQuickJS();
  const vm = module.newContext();
  try {
    const result = vm.evalCode(`const held=[];for(let i=0;i<160;i++)held.push(new Uint8Array(1024*1024));held.length`);
    assert.ok(result.error, "160 MiB of retained arrays must not fit");
    try { assert.match(vm.dump(result.error).message, /out of memory/); }
    finally { result.dispose(); }
    assert.ok(memory.buffer.byteLength <= DOCTOR_LIMITS.wasmBytes);
    assert.throws(() => memory.grow(DOCTOR_LIMITS.wasmBytes / 65536), RangeError);
  } finally { vm.dispose(); }
});

for (const [name, body, pattern] of [
  ["typed-array memory", `const a=[];for(let i=0;i<160;i++)a.push(new Uint8Array(1024*1024));`, /out of memory/],
  ["string memory", `const a=[];for(let i=0;i<160;i++)a.push(String(i)+'x'.repeat(1024*1024));`, /out of memory/],
  ["aggregate explanations even when errors are caught", `const message='x'.repeat(512*1024);for(let i=0;i<12;i++){try{ctx.report.finding({file:'entry.ts',line:1,message})}catch{}}`, /report output limit/],
  ["finding count even when errors are caught", `for(let i=0;i<10002;i++){try{ctx.report.finding({file:'entry.ts',line:1,message:'x'})}catch{}}`, /report output limit/],
  ["UTF-8 request bytes", `ctx.report.finding({file:'entry.ts',line:1,message:'😀'.repeat(300000)});`, /request limit/],
  ["cumulative SDK requests", `const p='x'.repeat(512*1024);for(let i=0;i<40;i++){try{ctx.files.read(p)}catch{}}`, /request limit/],
  ["cumulative SDK responses", `for(let i=0;i<140;i++){try{ctx.files.read('large.ts')}catch{}}`, /response limit/],
]) {
  test(`real runner refuses ${name}`, async t => {
    const f = fixture(t, body);
    if (name === "cumulative SDK responses") fs.writeFileSync(path.join(f.targetDir,"large.ts"), "x".repeat(1024*1024));
    await assert.rejects(runDoctor(f), refusal(pattern));
  });
}

test("oversized metadata and exported fixtures fail before certification", async t => {
  const f=fixture(t, "");
  fs.writeFileSync(f.programPath, `export const meta={id:'big',severity:'info',description:'x'.repeat(2*1024*1024)};export async function doctor(){}`);
  const result=await metaDoctor(f);
  assert.equal(result.meta,null);
  assert.match(result.cause.detail,/exported data limit/);
  fs.writeFileSync(f.programPath, `${meta}export async function doctor(){}`);
  const fixturesPath=path.join(f.dir,"fixtures.mjs");
  fs.writeFileSync(fixturesPath, `export const fixtures=[{name:'big',seed:{'entry.ts':'x'.repeat(9*1024*1024)},expected:[]}];`);
  await assert.rejects(verifyDoctor({...f, fixturesPath}),refusal(/exported data limit/));
});

test("oversized source reads are refused but useful explanations survive", async t => {
  const f=fixture(t, `ctx.report.finding({file:'entry.ts',line:1,message:'Await authentication before sending the request.'});`);
  assert.equal((await runDoctor(f)).findings[0].message,"Await authentication before sending the request.");
  fs.writeFileSync(path.join(f.targetDir,"large.ts"), "x".repeat(DOCTOR_LIMITS.fileBytes+1));
  fs.writeFileSync(f.programPath,`${meta}export async function doctor(ctx){ctx.files.read('large.ts')}`);
  await assert.rejects(runDoctor(f),refusal(/file size limit/));
});

test("oversized Doctor and fixture modules are refused before static scanning or import", async t => {
  const f=fixture(t, "");
  const largeComment="//"+"x".repeat(DOCTOR_LIMITS.sourceBytes);
  fs.writeFileSync(f.programPath,largeComment);
  await assert.rejects(runDoctor(f),refusal(/file size limit/));
  fs.writeFileSync(f.programPath,`${meta}export async function doctor(){}`);
  const fixturesPath=path.join(f.dir,"fixtures.mjs");
  fs.writeFileSync(fixturesPath,largeComment);
  await assert.rejects(verifyDoctor({...f, fixturesPath}),refusal(/file size limit/));
  fs.writeFileSync(fixturesPath,`export const fixtures=Array.from({length:1001},()=>({name:'x',seed:{},expected:[]}));`);
  await assert.rejects(verifyDoctor({...f, fixturesPath}),refusal(/fixture count limit/));
});

test("large guest exceptions cannot accumulate as verification diagnostics", async t => {
  const f=fixture(t,`throw new Error('x'.repeat(2*1024*1024));`);
  await assert.rejects(runDoctor(f),refusal(/diagnostic output limit/));
  const fixturesPath=path.join(f.dir,"fixtures.mjs");
  fs.writeFileSync(fixturesPath,`export const fixtures=Array.from({length:20},(_,i)=>({name:String(i),seed:{},expected:[]}));`);
  const result=await verifyDoctor({...f,fixturesPath});
  assert.ok(result.results.every(row=>!row.ok));
  assert.ok(Buffer.byteLength(JSON.stringify(result))<16*1024);
});

test("dot-env variants, masked reads, and analysis cannot disclose markers", async t => {
  const files=[".env",".env.local",".env.production","nested/.env"];
  const f=fixture(t, `
    const paths=${JSON.stringify(files)};
    const results=[];
    for(const file of paths) for(const method of [ctx.files.read,ctx.files.readMasked,ctx.analysis.bindings]) {
      try { method(file); results.push('READ'); } catch { results.push('DENIED'); }
    }
    try { results.push(...ctx.files.list(['.env']).map(x=>'LISTED:'+x)); } catch { results.push('DENIED'); }
    ctx.report.finding({file:'entry.ts',line:1,message:JSON.stringify(results)});
  `);
  fs.mkdirSync(path.join(f.targetDir,"nested"));
  for(const file of files) fs.writeFileSync(path.join(f.targetDir,file),"KEY=SYNTHETIC_ENV_SECRET_ONLY");
  const result=await runDoctor(f);
  assert.deepEqual(JSON.parse(result.findings[0].message),Array(13).fill("DENIED"));
  assert.ok(!JSON.stringify(result).includes("SYNTHETIC_ENV_SECRET_ONLY"));
});

test("a source-extension symlink to .env is denied", async t => {
  const f=fixture(t, `ctx.files.read('env-alias.ts')`);
  fs.writeFileSync(path.join(f.targetDir,".env"), "KEY=SYNTHETIC_ENV_SECRET_ONLY");
  try {fs.symlinkSync(path.join(f.targetDir,".env"),path.join(f.targetDir,"env-alias.ts"));}
  catch(error) {if(error.code==="EPERM")return t.skip("symlink privileges unavailable");throw error;}
  await assert.rejects(runDoctor(f),refusal(/outside source inventory/));
});

test("analysis configuration cannot alias .env and disclose it through a parse error", async t => {
  const f=fixture(t, ``);
  fs.writeFileSync(path.join(f.targetDir,".env"),"KEY=S3CR3T");
  try {fs.symlinkSync(path.join(f.targetDir,".env"),path.join(f.targetDir,"any-doctor.analysis.json"));}
  catch(error) {if(error.code==="EPERM")return t.skip("symlink privileges unavailable");throw error;}
  await assert.rejects(runDoctor(f),error=>{
    refusal(/configuration.*symlink/)(error);
    assert.ok(!error.detail.includes("S3CR3T"));
    return true;
  });
});

test("malformed config diagnostics never quote contents", async t => {
  const f=fixture(t, ``);
  fs.writeFileSync(path.join(f.targetDir,"any-doctor.analysis.json"),"KEY=S3CR3T");
  await assert.rejects(runDoctor(f),error=>{
    refusal(/malformed JSON/)(error);
    assert.ok(!error.detail.includes("S3CR3T"));
    return true;
  });
});

test("QuickJS loader environment strips credentials and Node startup hooks", async t => {
  const f=fixture(t, `
    const checks=[typeof process,typeof require,typeof fetch,
      ctx.files.read.constructor('return typeof process')()];
    ctx.report.finding({file:'entry.ts',line:1,message:JSON.stringify(checks)});
  `);
  const hook=path.join(f.dir,"preload.cjs");
  fs.writeFileSync(hook, `throw new Error('SYNTHETIC_STARTUP_HOOK_RAN')`);
  const previous={...process.env};
  process.env.ANY_DOCTOR_TEST_SECRET="SYNTHETIC_INHERITED_SECRET_ONLY";
  process.env.AWS_SECRET_ACCESS_KEY="SYNTHETIC_AWS_SECRET_ONLY";
  process.env.NODE_OPTIONS=`--require=${JSON.stringify(hook)}`;
  process.env.NODE_PATH=f.dir;
  try {
    // Inspect a real child with precisely the environment used by the loader.
    const probe=spawnSync(process.execPath,["-e",`console.log(JSON.stringify(Object.keys(process.env)))`],{env:quickjsEnvironment(),encoding:"utf8"});
    assert.equal(probe.status,0,probe.stderr);
    const keys=JSON.parse(probe.stdout);
    for(const key of ["ANY_DOCTOR_TEST_SECRET","AWS_SECRET_ACCESS_KEY","NODE_OPTIONS","NODE_PATH","HOME"]) assert.ok(!keys.includes(key));
    const result=await runDoctor(f);
    assert.deepEqual(JSON.parse(result.findings[0].message),Array(4).fill("undefined"));
    assert.ok(!JSON.stringify(result).includes("SYNTHETIC_INHERITED_SECRET_ONLY"));
    fs.writeFileSync(f.programPath,`${meta}export async function doctor(ctx){ctx.report.finding({file:'entry.ts',line:1,message:process.env.ANY_DOCTOR_TEST_SECRET});}`);
    await assert.rejects(runDoctor(f),error=>{
      refusal(/process.*not defined/)(error);
      assert.ok(!error.detail.includes("SYNTHETIC_INHERITED_SECRET_ONLY"));
      return true;
    });
  } finally {
    for(const key of ["ANY_DOCTOR_TEST_SECRET","AWS_SECRET_ACCESS_KEY","NODE_OPTIONS","NODE_PATH"]) {
      if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];
    }
  }
});

// The flush callback for a response and the loader's next request are separate
// events, and the platform does not fix their order. These synthetic loaders
// hold a response unread so the transport is provably still waiting for its
// flush, then ask again: one early request must be answered after the flush,
// and a second one is pipelining.
function unreadResponseLoader(t, extraRequests) {
  const f = fixture(t, "");
  // Large enough that its analysis response cannot fit in a pipe buffer.
  fs.writeFileSync(path.join(f.targetDir, "entry.ts"), Array.from({ length: 4000 }, (_, i) => `export const value${i} = ${i};`).join("\n"));
  const root = fs.realpathSync(f.targetDir);
  const request = kind => SEARCH_REQUEST + JSON.stringify({ op: "analysis", root, kind, file: "entry.ts" }) + "\n";
  const body = `
    const fs = require("fs");
    const requests = ${JSON.stringify(Array.from({ length: extraRequests }, () => request("bindings")))};
    let received = "";
    fs.writeSync(3, ${JSON.stringify(request("calls"))});
    // Bytes of the first response are arriving and none has been consumed.
    process.stdin.once("readable", () => {
      for (const next of requests) fs.writeSync(3, next);
      process.stdin.on("data", chunk => {
        received += chunk;
        const lines = received.split("\\n").filter(Boolean);
        if (received.endsWith("\\n") && lines.length === 1 + requests.length) {
          process.stdout.write(JSON.stringify(lines.map(line => Object.keys(JSON.parse(line.slice(${SEARCH_RESULT.length})).file).sort().slice(0, 2))));
          process.exit(0);
        }
      });
    });`;
  const child = spawn(process.execPath, ["-e", body], { stdio: ["pipe", "pipe", "pipe", "pipe"], timeout: 30000 });
  return collectLoaderOutput(child, { kind: "run", root });
}

test("a request that arrives before the previous response has flushed is answered after it", async t => {
  const result = await unreadResponseLoader(t, 1);
  assert.equal(result.stderr, "");
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), [["calls", "differences"], ["bindings", "file"]]);
});

test("a second request before that flush is refused as pipelining", async t => {
  const result = await unreadResponseLoader(t, 2);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /output limit exceeded: pipelined host request/);
});

// Exercise the same parent transport using synthetic pipe producers. There
// is no production Node-doctor escape hatch for generating these failures.
for(const [stream, body] of [
  ["stdout",`process.stdout.write('x'.repeat(17*1024*1024));`],
  ["stderr",`process.stderr.write('x'.repeat(2*1024*1024));`],
  ["host request frame",`require('fs').writeSync(3,'x'.repeat(2*1024*1024));`],
  ["pipelined host request",`require('fs').writeSync(3,'x\\n'.repeat(9*1024*1024));`],
]) {
  test(`parent kills child on excessive ${stream}`,async t=>{
    const child = spawn(process.execPath, ['-e', body], {stdio:['pipe','pipe','pipe','pipe'], timeout:10000});
    const result = await collectLoaderOutput(child, {kind:'meta'});
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`output limit exceeded: ${stream}`));
  });
}

test("caught console floods still fail the default runner", async t => {
  const f=fixture(t, `try { console.log('x'.repeat(2*1024*1024)); } catch {} `);
  await assert.rejects(runDoctor(f), refusal(/console output limit/));
});
