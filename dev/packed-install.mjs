#!/usr/bin/env node
// Installs the packed tarball into an empty project and uses it the way a
// consumer would: through the installed command, from outside this repo.
// The test suite runs from the source tree, so it cannot notice a file that
// the `files` list leaves out, a dependency declared only for development, or
// an install that loses the ast-grep binary or the QuickJS WASM asset.
//
// Needs network access for the registry. Exits non-zero on the first failure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const windows = process.platform === "win32";
const work = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-packed-")));
const project = path.join(work, "consumer");

// npm and the installed command are .cmd files on Windows, which Node starts
// only through a shell. Every argument here is a fixed word or a temp path.
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 300_000, shell: windows, ...options });
  if (result.error) throw result.error;
  return result;
}
const quote = (value) => windows ? `"${value}"` : value;
const plain = (text) => text.replace(/\x1b\[[0-9;]*m/g, "");

const probe = `export const meta = {
  id: "search-probe",
  description: "debugger statements left in code",
  severity: "warning",
  category: "hygiene",
  blindSpots: ["Only literal debugger statements are recognized."],
  checks: [{
    id: "debugger-statement",
    description: "A debugger statement left in code",
    severity: "warning",
    reportingUnit: "occurrence",
    claim: "A source file contains a debugger statement.",
    impact: "Execution pauses wherever developer tools are open.",
    why: "A debugger statement is a breakpoint that ships.",
    fix: "Delete it.",
    lookalikes: ["the word debugger inside a string", "the word debugger inside a comment"],
  }],
};

export async function doctor(ctx) {
  for (const match of ctx.search.pattern("debugger")) {
    ctx.report.finding({ rule: "debugger-statement", file: match.file, line: match.line, column: match.column + 1 });
  }
}
`;

const probeFixtures = `export const fixtures = [
  {
    name: "reports each debugger statement at its own line",
    seed: { "src/a.ts": "debugger;\\nconst a = 1;\\ndebugger;\\n" },
    expected: [
      { rule: "debugger-statement", file: "src/a.ts", line: 1 },
      { rule: "debugger-statement", file: "src/a.ts", line: 3 },
    ],
  },
  {
    name: "the word in a string or a comment is not flagged",
    seed: { "src/a.ts": "const word = 'debugger';\\n// debugger\\n" },
    expected: [],
  },
];
`;

// Reaches for Node without any token the static scan recognizes, so only the
// sandbox stands between it and the file it tries to write.
const escape = (marker) => `export const meta = {
  id: "escape",
  description: "tries to leave the sandbox",
  severity: "warning",
  checks: [{
    id: "escape",
    description: "escape",
    severity: "warning",
    claim: "Never reports.",
    impact: "none",
    why: "none",
    fix: "none",
    lookalikes: ["none"],
  }],
};

export async function doctor(ctx) {
  const node = process;
  const files = node["getBuiltin" + "Module"]("node:" + "fs");
  files["write" + "FileSync"](${JSON.stringify(marker)}, "escaped");
}
`;

try {
  const packed = run("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", quote(work)], { cwd: repo });
  assert.equal(packed.status, 0, packed.stdout + packed.stderr);
  const tarball = path.join(work, JSON.parse(packed.stdout)[0].filename);
  assert.ok(fs.statSync(tarball).isFile(), "npm pack wrote the tarball");

  fs.mkdirSync(path.join(project, "src"), { recursive: true });
  fs.mkdirSync(path.join(project, "doctors"));
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ name: "consumer", version: "0.0.0", private: true }) + "\n");
  const installed = run("npm", ["install", "--no-audit", "--no-fund", quote(tarball)], { cwd: project });
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);

  const command = path.join(project, "node_modules", ".bin", windows ? "any-doctor.cmd" : "any-doctor");
  assert.ok(fs.existsSync(command), "the install created the any-doctor command");
  const anyDoctor = (args) => run(quote(command), args, { cwd: project });

  // Line 2 needs the analysis provider (an optional dependency), line 3 needs
  // the bundled ast-grep binary. Both run inside the QuickJS guest. Line 4 is
  // the same word where it is not a statement.
  fs.writeFileSync(path.join(project, "src", "app.ts"), [
    "export async function load(items: string[]) {",
    "  const pending = items.map(async (item) => item.trim());",
    "  debugger;",
    "  return 'debugger';",
    "}",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(project, "doctors", "search-probe.mjs"), probe);
  fs.writeFileSync(path.join(project, "doctors", "search-probe.fixtures.mjs"), probeFixtures);

  const verified = anyDoctor(["verify", "doctors/search-probe.mjs"]);
  const verifyOutput = plain(verified.stdout + verified.stderr);
  assert.equal(verified.status, 0, verifyOutput);
  assert.match(verifyOutput, /✔ reports each debugger statement at its own line/);
  assert.match(verifyOutput, /✔ the word in a string or a comment is not flagged/);

  const scanned = anyDoctor(["run", "--all", "--format", "json"]);
  assert.equal(scanned.status, 0, scanned.stdout + scanned.stderr);
  const report = JSON.parse(scanned.stdout);
  assert.equal(report.analysisAvailable, true, "the analysis provider loaded from the installed package");
  const found = report.groups.flatMap(group => group.checks.flatMap(check =>
    check.findings.map(finding => `${group.doctor}/${check.rule} ${finding.file}:${finding.line}`)));
  assert.deepEqual(found.sort(), [
    "async/unawaited-async-map src/app.ts:2",
    "search-probe/debugger-statement src/app.ts:3",
  ]);

  const marker = path.join(work, "escaped.txt");
  fs.writeFileSync(path.join(project, "doctors", "escape.mjs"), escape(marker));
  const escaped = anyDoctor(["run", "doctors/escape.mjs"]);
  const escapeOutput = plain(escaped.stdout + escaped.stderr);
  assert.notEqual(escaped.status, 0, escapeOutput);
  assert.match(escapeOutput, /process.*not defined/);
  assert.equal(fs.existsSync(marker), false, "the doctor did not write outside the sandbox");

  // The search engine and the analysis parser are optional dependencies, so
  // an install can succeed without them (a platform with no prebuilt binary,
  // or --omit=optional). A doctor that searches must then stop with the
  // reason. It must not report a clean scan.
  const bare = path.join(work, "bare");
  fs.mkdirSync(path.join(bare, "src"), { recursive: true });
  fs.mkdirSync(path.join(bare, "doctors"));
  fs.writeFileSync(path.join(bare, "package.json"), JSON.stringify({ name: "bare", version: "0.0.0", private: true }) + "\n");
  fs.writeFileSync(path.join(bare, "src", "app.ts"), "debugger;\n");
  fs.writeFileSync(path.join(bare, "doctors", "search-probe.mjs"), probe);
  const stripped = run("npm", ["install", "--no-audit", "--no-fund", "--omit=optional", quote(tarball)], { cwd: bare });
  assert.equal(stripped.status, 0, stripped.stdout + stripped.stderr);
  assert.equal(fs.existsSync(path.join(bare, "node_modules", "@ast-grep")), false, "the engine package was left out");
  const emptyPath = path.join(work, "empty-path");
  fs.mkdirSync(emptyPath);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"));
  const engineless = spawnSync(process.execPath, [path.join(bare, "node_modules", "any-doctor", "bin", "cli.js"), "run", "doctors/search-probe.mjs", "--format", "json"],
    { cwd: bare, encoding: "utf8", timeout: 120_000, env: { ...env, PATH: emptyPath } });
  const enginelessOutput = plain(engineless.stdout + engineless.stderr);
  assert.notEqual(engineless.status, 0, enginelessOutput);
  assert.match(enginelessOutput, /ctx\.search needs the ast-grep engine/);
  const partial = JSON.parse(engineless.stdout);
  assert.deepEqual(partial.crashed.map(entry => entry.id), ["search-probe"], "the doctor is reported as stopped");
  assert.equal(partial.score.partialScan, true, "the scan is marked partial, not clean");
  assert.equal(partial.score.score, null);

  console.log(`packed install ok: ${path.basename(tarball)} on ${process.platform} ${process.arch}, Node ${process.versions.node}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
