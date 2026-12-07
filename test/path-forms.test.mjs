// Ways the same place can be named differently: a directory link (a junction
// on Windows) and a spelling that differs only in case. Every call crosses the
// real runner, QuickJS guest and host channel.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runDoctor } from "../bin/runner.js";

// The one legitimate file: one call, and what the guest reads back is its length.
const ENTRY = "fetch('inside');\n";
const usable = { read: { ok: ENTRY.length }, calls: { ok: 1 } };
const meta = `export const meta = { id: 'probe', description: 'Synthetic path probe', severity: 'info' };`;

// Asks for the same file through every guest-callable read path and reports
// what each one answered.
const probe = (names) => `${meta}
export async function doctor(ctx) {
  const attempt = (call) => { try { return { ok: call() }; } catch (error) { return { refused: String(error.message) }; } };
  const out = { list: ctx.files.list(), search: ctx.search.pattern('fetch($A)').map(match => match.file), names: {} };
  for (const name of ${JSON.stringify(names)}) {
    out.names[name] = {
      read: attempt(() => ctx.files.read(name).length),
      calls: attempt(() => ctx.analysis.calls(name).calls.length),
    };
  }
  ctx.report.finding({ file: 'entry.ts', line: 1, message: JSON.stringify(out) });
}`;

function fixture(t, names) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-path-forms-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const targetDir = path.join(dir, "target");
  fs.mkdirSync(targetDir);
  fs.writeFileSync(path.join(targetDir, "entry.ts"), ENTRY);
  const programPath = path.join(dir, "probe.mjs");
  fs.writeFileSync(programPath, probe(names));
  return { dir, targetDir, programPath };
}

const answers = async (f) => JSON.parse((await runDoctor(f)).findings[0].message);

test("a directory link out of the target exposes nothing through list, read, search or analysis", async t => {
  const f = fixture(t, ["entry.ts", "linked/outside.ts"]);
  const outside = path.join(f.dir, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "outside.ts"), "fetch('SYNTHETIC_OUTSIDE_ONLY');\n");
  // A junction on Windows, which needs no privilege and is how a directory is
  // usually aliased there. Elsewhere the type is ignored and this is a symlink.
  fs.symlinkSync(outside, path.join(f.targetDir, "linked"), "junction");
  assert.equal(fs.readFileSync(path.join(f.targetDir, "linked", "outside.ts"), "utf8"), "fetch('SYNTHETIC_OUTSIDE_ONLY');\n", "the link itself works");

  const out = await answers(f);
  assert.deepEqual(out.list, ["entry.ts"]);
  assert.deepEqual(out.search, ["entry.ts"], "search finds the file inside and nothing behind the link");
  assert.deepEqual(out.names["entry.ts"], usable, "the legitimate file is fully usable");
  assert.match(out.names["linked/outside.ts"].read.refused, /outside source inventory/);
  assert.match(out.names["linked/outside.ts"].calls.refused, /outside source inventory/);
});

test("a file is authorized under its exact name, not a spelling that differs in case", async t => {
  const f = fixture(t, ["entry.ts", "ENTRY.TS", "Entry.ts"]);
  const out = await answers(f);
  assert.deepEqual(out.names["entry.ts"], usable);
  for (const name of ["ENTRY.TS", "Entry.ts"]) {
    assert.match(out.names[name].read.refused, /outside source inventory/, name);
    assert.match(out.names[name].calls.refused, /outside source inventory/, name);
  }
});

test("a target spelled in another case scans the same files under their real names", async t => {
  const f = fixture(t, ["entry.ts"]);
  const respelled = path.join(path.dirname(f.targetDir), "TARGET");
  if (!fs.existsSync(respelled)) return t.skip("this file system distinguishes case");
  const out = await answers({ ...f, targetDir: respelled });
  assert.deepEqual(out.list, ["entry.ts"]);
  assert.deepEqual(out.search, ["entry.ts"]);
  assert.deepEqual(out.names["entry.ts"], usable);
});
