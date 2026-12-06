// Host-boundary regressions found by adversarial review of the QuickJS runner.
// Every case crosses the real runner, loader, analysis worker and search engine.
// All markers are synthetic; no real credential or outside file is involved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runDoctor } from "../bin/runner.js";
import { resolveAstGrepBinary } from "../bin/engine.js";

const repo = fileURLToPath(new URL("..", import.meta.url));
const engineMissing = resolveAstGrepBinary() === null && "ast-grep engine not installed";
const meta = `export const meta = { id: 'probe', description: 'Synthetic boundary probe', severity: 'info' };`;

function workspace(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-boundary-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const targetDir = path.join(dir, "target");
  const write = (rel, content) => {
    const abs = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  write("src/app.ts", 'export const pub = "PUBLIC_SOURCE_MARKER";\n');
  const program = (source) => {
    const programPath = path.join(dir, "probe.mjs");
    fs.writeFileSync(programPath, source);
    return programPath;
  };
  return { dir, targetDir, write, program };
}

// The source inventory is JS/TS files outside dependency and hidden directories.
// Structural search is one more read path and must not be wider than that.
test("structural search cannot read files outside the source inventory", { skip: engineMissing }, async t => {
  const w = workspace(t);
  const outside = {
    "secrets.json": '{"apiKey":"CANARY_JSON"}\n',
    "config/prod.yaml": "db:\n  password: CANARY_YAML\n",
    "deploy/prod.env": "API_KEY=CANARY_ENVFILE\n",
    "scripts/deploy.sh": "export TOKEN=CANARY_SHELL\n",
    "infra/terraform.tfvars": 'db_password = "CANARY_HCL"\n',
    "node_modules/pkg/index.ts": 'export const dep = "CANARY_DEPENDENCY";\n',
  };
  for (const [rel, content] of Object.entries(outside)) w.write(rel, content);
  const programPath = w.program(`${meta}
    export async function doctor(ctx) {
      const seen = { refused: [], files: {} };
      for (const language of ['Json', 'Yaml', 'Bash', 'Hcl', 'Html', 'Python']) {
        try { for (const match of ctx.search.pattern('$A', language)) seen.files[match.file] = match.text; }
        catch { seen.refused.push(language); }
      }
      for (const match of ctx.search.pattern('$A')) seen.files[match.file] = (seen.files[match.file] ?? '') + match.text;
      for (const match of ctx.search.rule({ pattern: 'export const $A = $B' })) seen.files[match.file] = (seen.files[match.file] ?? '') + match.text;
      for (const match of ctx.search.rules([{ id: 'all', pattern: 'export const $A = $B' }])) seen.files[match.file] = (seen.files[match.file] ?? '') + match.text;
      ctx.report.finding({ rule: 'probe', file: 'src/app.ts', line: 1, message: JSON.stringify(seen) });
    }`);
  const result = await runDoctor({ programPath, targetDir: w.targetDir });
  assert.equal(result.findings.length, 1);
  const seen = JSON.parse(result.findings[0].message);
  assert.doesNotMatch(JSON.stringify(result), /CANARY_/);
  assert.deepEqual(Object.keys(seen.files), ["src/app.ts"]);
  // Positive control: legitimate source search still answers through all three shapes.
  assert.equal(seen.files["src/app.ts"].split("PUBLIC_SOURCE_MARKER").length - 1 >= 3, true);
  assert.deepEqual(seen.refused, ["Json", "Yaml", "Bash", "Hcl", "Html", "Python"]);
});

// ast-grep discovers sgconfig.yml from the working directory upward, and that
// file can name a native parser library to load. A scanned repository must not
// be able to configure the engine. The planted library here is inert bytes: the
// observable difference is whether the engine tried to use the repository config.
test("a scanned repository's sgconfig.yml does not configure the search engine", { skip: engineMissing }, t => {
  const w = workspace(t);
  w.write("native/fake-parser.bin", "not a loadable library\n");
  w.write("sgconfig.yml", [
    "ruleDirs: []",
    "customLanguages:",
    "  fake:",
    "    libraryPath: native/fake-parser.bin",
    "    extensions: [fake]",
    "    expandoChar: _",
    "",
  ].join("\n"));
  const programPath = w.program(`${meta}
    export async function doctor(ctx) {
      let outcome;
      try { outcome = 'matches:' + ctx.search.pattern('const $A = $B').length; }
      catch (error) { outcome = 'search failed'; }
      ctx.report.finding({ rule: 'probe', file: 'src/app.ts', line: 1, message: outcome });
    }`);
  // The engine inherits the CLI's working directory; run from inside the repository.
  const script = `import { runDoctor } from ${JSON.stringify(pathToFileURL(path.join(repo, "bin/runner.js")).href)};
    const result = await runDoctor({ programPath: ${JSON.stringify(programPath)}, targetDir: process.cwd() });
    process.stdout.write(JSON.stringify(result.findings.map(finding => finding.message)));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: w.targetDir, encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), ["matches:1"]);
});

// Doctor-authored strings are untrusted data that the CLI prints. Terminal
// control sequences could retitle, clear or rewrite the user's terminal, and
// bidirectional overrides can reorder what a reviewer reads.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

test("doctor-authored text reaches callers without terminal control characters", async t => {
  const w = workspace(t);
  const programPath = w.program(`
    export const meta = { id: 'probe', severity: 'info',
      description: 'title \\u001b]0;HIJACK\\u0007 clear \\u001b[2J',
      checks: [{ id: 'probe', label: 'label \\u009b31m \\u202Ereversed', claim: 'c', lookalikes: ['l'] }] };
    export async function doctor(ctx) {
      console.error('diagnostic \\u001b[1A\\u001b[2K');
      ctx.report.finding({ rule: 'probe', file: 'src/app.ts', line: 1,
        message: 'first line\\n\\tsecond line\\r\\u001b[1A\\u001b[2Koverwritten \\u2066isolate',
        ['key\\u001b[31m']: 'value' });
    }`);
  const result = await runDoctor({ programPath, targetDir: w.targetDir });
  const strings = [];
  JSON.stringify(result, (key, value) => { strings.push(key); if (typeof value === "string") strings.push(value); return value; });
  for (const text of strings) assert.doesNotMatch(text, CONTROL);
  // Line breaks and tabs are ordinary text and are preserved; only the controls go.
  assert.equal(result.findings[0].message, "first line\n\tsecond line[1A[2Koverwritten isolate");
  assert.equal(result.meta.description, "title ]0;HIJACK clear [2J");
});

test("a crashing doctor's diagnostics carry no terminal control characters", async t => {
  const w = workspace(t);
  const programPath = w.program(`${meta}
    export async function doctor(ctx) {
      console.error('\\u001b]0;HIJACK\\u0007 diagnostic \\u001b[2J');
      throw new Error('boom \\u001b[1A\\u001b[2K\\rrewritten');
    }`);
  await assert.rejects(runDoctor({ programPath, targetDir: w.targetDir }), error => {
    assert.equal(error._tag, "DoctorCrashed");
    assert.match(error.detail, /boom/);
    assert.doesNotMatch(error.detail, CONTROL);
    return true;
  });
});

// A finding or check whose fields have the wrong type must stop the doctor
// with a typed failure. Before the contract decoded them, a severity outside
// error|warning|info reached the score as NaN and the report as "undefined".
test("wrongly typed findings and check metadata fail the doctor instead of reaching the report", async t => {
  const w = workspace(t);
  const run = body => runDoctor({ programPath: w.program(body), targetDir: w.targetDir });
  const finding = fields => `${meta}
    export async function doctor(ctx) { ctx.report.finding({ rule: 'probe', file: 'src/app.ts', line: 1, ${fields} }); }`;
  for (const [fields, problem] of [
    ["severity: 'critical'", /invalid finding: severity must be one of error\|warning\|info/],
    ["message: { nested: true }", /invalid finding: message must be a string/],
    ["column: 'x'", /invalid finding: column must be/],
    ["evidence: 'nope'", /invalid finding: evidence must be an object/],
  ]) {
    await assert.rejects(run(finding(fields)), error => {
      assert.equal(error._tag, "DoctorCrashed", fields);
      assert.match(error.detail, problem);
      return true;
    });
  }
  await assert.rejects(run(`export const meta = { id: 'probe', description: 'd', severity: 'info', checks: [{ id: 'c', severity: 'critical' }] };
    export async function doctor(ctx) {}`), error => {
    assert.match(error.detail, /invalid doctor meta: meta\.checks\[0\]\.severity must be one of/);
    return true;
  });
  // Positive control: every declared field, correctly typed, arrives unchanged.
  const result = await run(finding("column: 13, message: 'kept', severity: 'warning', evidence: { endLine: 1, endColumn: 20 }"));
  assert.deepEqual(result.findings, [{ rule: "probe", file: "src/app.ts", line: 1, column: 13, message: "kept", severity: "warning", evidence: { endLine: 1, endColumn: 20 } }]);
});
