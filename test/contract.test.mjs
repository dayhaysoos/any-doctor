import { test } from "node:test";
import assert from "node:assert/strict";

const { compareFindings, decodeSearchOp, findingProblems, metaProblems, RESULT_SENTINEL, PROTOCOL_VERSION, resolveFinding, modeArgs, decodeLoaderArgs } = (await import("../bin/contract.js"));

test("Mode round-trip: encoded once, decoded once, identical on both sides", () => {
  const program = "/repo/doctors/x.mjs";
  const cases = [
    { kind: "run", root: "/repo" },
    { kind: "verify", fixtures: "/repo/doctors/x.fixtures.mjs" },
    { kind: "meta" },
  ];
  for (const mode of cases) {
    assert.deepEqual(decodeLoaderArgs(modeArgs(mode, program)), { program, mode });
  }
});

test("decodeLoaderArgs: rejects argv that is no mode at all", () => {
  assert.equal(decodeLoaderArgs([]), null);
  assert.equal(decodeLoaderArgs(["--verify"]), null, "a flag where the program belongs");
  assert.equal(decodeLoaderArgs(["p.mjs"]), null, "run mode needs a root");
  assert.equal(decodeLoaderArgs(["p.mjs", "--meta", "extra"]), null);
  assert.equal(decodeLoaderArgs(["p.mjs", "--verify"]), null, "verify needs fixtures");
});

const META = {
  id: "stripe-doctor",
  description: "Deprecated Stripe usage",
  severity: "warning",
  category: "bugs",
  blindSpots: ["aliased clients"],
  checks: [
    { id: "charges-create", description: "Direct legacy charge creation", severity: "error", impact: "money moves wrong", why: "charges.create is legacy", fix: "use paymentIntents" },
    { id: "no-severity-check", description: "Check without its own severity" },
  ],
};

test("compareFindings: exact set passes when actual equals expected", () => {
  const diff = compareFindings(
    [{ file: "a.ts", line: 2 }],
    [{ file: "a.ts", line: 2 }]
  );
  assert.deepEqual(diff, { missing: [], unexpected: [] });
});

test("compareFindings: a missing expected finding is reported", () => {
  const diff = compareFindings(
    [{ file: "a.ts", line: 2 }],
    []
  );
  assert.deepEqual(diff, { missing: [{ file: "a.ts", line: 2 }], unexpected: [] });
});

test("compareFindings: an unexpected finding is reported (precision gate)", () => {
  const diff = compareFindings(
    [],
    [{ file: "b.ts", line: 7 }]
  );
  assert.deepEqual(diff, { missing: [], unexpected: [{ file: "b.ts", line: 7 }] });
});

test("compareFindings: message and severity differences do not matter", () => {
  const diff = compareFindings(
    [{ file: "a.ts", line: 2 }],
    [{ file: "a.ts", line: 2, message: "anything", severity: "error" }]
  );
  assert.deepEqual(diff, { missing: [], unexpected: [] });
});

test("compareFindings: the rule is part of the match (D20 — the gate is rule-aware)", () => {
  const diff = compareFindings(
    [{ rule: "check-a", file: "a.ts", line: 2 }],
    [{ rule: "check-b", file: "a.ts", line: 2 }]
  );
  assert.deepEqual(diff, {
    missing: [{ rule: "check-a", file: "a.ts", line: 2 }],
    unexpected: [{ rule: "check-b", file: "a.ts", line: 2 }],
  });
});

test("compareFindings: rule-less expected matches only rule-less findings", () => {
  const diff = compareFindings(
    [{ file: "a.ts", line: 2 }],
    [{ rule: "check-a", file: "a.ts", line: 2 }]
  );
  assert.deepEqual(diff, {
    missing: [{ file: "a.ts", line: 2 }],
    unexpected: [{ rule: "check-a", file: "a.ts", line: 2 }],
  });
});

test("compareFindings: same rule+location twice against one expected leaves one unexpected (multiset)", () => {
  const diff = compareFindings(
    [{ rule: "check-a", file: "a.ts", line: 2 }],
    [
      { rule: "check-a", file: "a.ts", line: 2 },
      { rule: "check-a", file: "a.ts", line: 2 },
    ]
  );
  assert.deepEqual(diff, { missing: [], unexpected: [{ rule: "check-a", file: "a.ts", line: 2 }] });
});

test("compareFindings: a doubled expectation needs two findings (multiset)", () => {
  const diff = compareFindings(
    [
      { rule: "check-a", file: "a.ts", line: 2 },
      { rule: "check-a", file: "a.ts", line: 2 },
    ],
    [{ rule: "check-a", file: "a.ts", line: 2 }]
  );
  assert.deepEqual(diff, { missing: [{ rule: "check-a", file: "a.ts", line: 2 }], unexpected: [] });
});

test("decodeSearchOp: known ops decode, unknown ops are loud with the known list", () => {
  assert.deepEqual(decodeSearchOp("pattern"), { op: "pattern" });
  assert.deepEqual(decodeSearchOp("rule"), { op: "rule" });
  assert.deepEqual(decodeSearchOp("rules"), { op: "rules" });
  assert.deepEqual(decodeSearchOp("analysis"), { op: "analysis" });
  assert.match(decodeSearchOp("analysiss").error, /unknown search-channel op "analysiss"/);
  assert.match(decodeSearchOp(undefined).error, /known ops: pattern, rule, rules, analysis/);
});

test("protocol constants exist and are versioned", () => {
  assert.equal(typeof RESULT_SENTINEL, "string");
  assert.ok(RESULT_SENTINEL.length > 0);
  assert.equal(PROTOCOL_VERSION, 1);
});

test("resolveFinding: per-finding severity override wins over check and doctor", () => {
  const j = resolveFinding(META, { rule: "charges-create", file: "a.ts", line: 1, severity: "info" });
  assert.equal(j.severity, "info");
  assert.equal(j.declaredSeverity, "error");
});

test("resolveFinding: ladder falls back check severity, then doctor default", () => {
  assert.equal(resolveFinding(META, { rule: "charges-create", file: "a.ts", line: 1 }).severity, "error");
  assert.equal(resolveFinding(META, { rule: "no-severity-check", file: "a.ts", line: 1 }).severity, "warning");
  assert.equal(resolveFinding(META, { file: "a.ts", line: 1 }).severity, "warning");
});

test("resolveFinding: joins check fields, keys, category, and blind spots", () => {
  const j = resolveFinding(META, { rule: "charges-create", file: "a.ts", line: 1 });
  assert.equal(j.checkKey, "stripe-doctor/charges-create");
  assert.equal(j.doctorId, "stripe-doctor");
  assert.equal(j.description, "Direct legacy charge creation");
  assert.equal(j.category, "bugs");
  assert.equal(j.impact, "money moves wrong");
  assert.deepEqual(j.blindSpots, ["aliased clients"]);
  assert.deepEqual(j.finding, { rule: "charges-create", file: "a.ts", line: 1 });
});

test("resolveFinding: unpartitioned doctor keys to itself and defaults to doctor meta", () => {
  const j = resolveFinding({ id: "other", description: "Other checks", severity: "info" }, { file: "b.ts", line: 7 });
  assert.equal(j.checkKey, "other/other");
  assert.equal(j.checkId, "other");
  assert.equal(j.description, "Other checks");
  assert.equal(j.severity, "info");
  assert.equal(j.category, "general");
});

test("fixturesPathFor: one home for the fixtures-naming convention", async () => {
  const { fixturesPathFor } = await import("../bin/contract.js");
  assert.equal(fixturesPathFor("/x/doctors/d.mjs"), "/x/doctors/d.fixtures.mjs");
  assert.equal(fixturesPathFor("d.cjs"), "d.fixtures.mjs");
  assert.equal(fixturesPathFor("d.js"), "d.fixtures.mjs");
});

test("runCommandFor: default and invocation-aware re-run command", async () => {
  const { runCommandFor } = await import("../bin/contract.js");
  assert.equal(runCommandFor("doctors/d.mjs", "src"), 'any-doctor run "doctors/d.mjs" "src"');
  assert.equal(runCommandFor("doctors/d.mjs", "src", 'node "/abs/cli.js"'), 'node "/abs/cli.js" run "doctors/d.mjs" "src"');
});

// Doctor-authored meta and findings are decoded at the contract. Expectations
// come from the declared types in contract.ts, not from the decoder's output.
test("findingProblems accepts every declared finding shape", () => {
  for (const finding of [
    { file: "src/a.ts", line: 1 },
    { file: "src/a.ts", line: 12, column: 0 },
    { rule: "r", file: "src/a.ts", line: 3, column: 7, message: "m", severity: "warning", evidence: { endLine: 4, endColumn: 0 } },
    { file: "src/a.ts", line: 3, evidence: { endLine: 3 } },
    { file: "src/a.ts", line: 1, note: { anything: ["inert"] } },
  ]) assert.deepEqual(findingProblems(finding), [], JSON.stringify(finding));
});

test("findingProblems names each wrongly typed field", () => {
  const cases = [
    [null, /must be an object/], ["src/a.ts:1", /must be an object/], [[{ file: "a.ts", line: 1 }], /must be an object/],
    [{ line: 1 }, /file must be/], [{ file: "", line: 1 }, /file must be/], [{ file: 7, line: 1 }, /file must be/],
    [{ file: "a.ts" }, /line must be/], [{ file: "a.ts", line: 0 }, /line must be/], [{ file: "a.ts", line: 1.5 }, /line must be/],
    [{ file: "a.ts", line: "1" }, /line must be/], [{ file: "a.ts", line: null }, /line must be/],
    [{ file: "a.ts", line: 1, column: -1 }, /column must be/], [{ file: "a.ts", line: 1, column: "x" }, /column must be/],
    [{ file: "a.ts", line: 1, rule: 123 }, /rule must be/], [{ file: "a.ts", line: 1, message: { a: 1 } }, /message must be/],
    [{ file: "a.ts", line: 1, severity: "critical" }, /severity must be one of error\|warning\|info — got "critical"/],
    [{ file: "a.ts", line: 1, severity: "ERROR" }, /severity must be/], [{ file: "a.ts", line: 1, severity: null }, /severity must be/],
    [{ file: "a.ts", line: 1, evidence: "nope" }, /evidence must be an object/],
    [{ file: "a.ts", line: 1, evidence: {} }, /evidence\.endLine must be/],
    [{ file: "a.ts", line: 1, evidence: { endLine: 2, endColumn: -3 } }, /evidence\.endColumn must be/],
  ];
  for (const [finding, expected] of cases) assert.match(findingProblems(finding).join("; "), expected, JSON.stringify(finding));
  // Every problem is reported, not only the first.
  assert.equal(findingProblems({ file: 1, line: 0, severity: "x", rule: 2 }).length, 4);
});

test("metaProblems accepts declared meta and names each wrongly typed field", () => {
  const meta = { id: "d", description: "desc", severity: "info" };
  assert.deepEqual(metaProblems(meta), []);
  assert.deepEqual(metaProblems({ ...meta, category: "c", blindSpots: ["b"], checks: [
    { id: "c1" },
    { id: "c2", description: "d", severity: "error", impact: "i", why: "w", fix: "f", needs: ["calls"], claim: "c",
      lookalikes: ["l"], onUnknown: "skip", reportingUnit: "file", revision: 2, recipe: { name: "forbidden-call", query: {} }, label: "extra" },
  ] }), []);
  const cases = [
    [undefined, /missing meta export/], [[], /missing meta export/],
    [{ ...meta, id: 1 }, /meta\.id must be a string/], [{ ...meta, description: null }, /meta\.description must be a string/],
    [{ id: "d", description: "x" }, /meta\.severity must be one of error\|warning\|info — got undefined/],
    [{ ...meta, severity: "critical" }, /meta\.severity must be/],
    [{ ...meta, category: 3 }, /meta\.category/], [{ ...meta, blindSpots: "one" }, /meta\.blindSpots/], [{ ...meta, blindSpots: [1] }, /meta\.blindSpots/],
    [{ ...meta, checks: {} }, /meta\.checks must be an array/], [{ ...meta, checks: [null] }, /meta\.checks\[0\] must be an object/],
    [{ ...meta, checks: [{ id: "ok" }, { description: "no id" }] }, /meta\.checks\[1\]\.id must be/],
    [{ ...meta, checks: [{ id: "c", severity: "critical" }] }, /meta\.checks\[0\]\.severity must be one of/],
    [{ ...meta, checks: [{ id: "c", why: 1 }] }, /meta\.checks\[0\]\.why must be a string/],
    [{ ...meta, checks: [{ id: "c", needs: "calls" }] }, /meta\.checks\[0\]\.needs must be an array of strings/],
    [{ ...meta, checks: [{ id: "c", onUnknown: "ignore" }] }, /meta\.checks\[0\]\.onUnknown/],
    [{ ...meta, checks: [{ id: "c", reportingUnit: "line" }] }, /meta\.checks\[0\]\.reportingUnit/],
    [{ ...meta, checks: [{ id: "c", revision: "2" }] }, /meta\.checks\[0\]\.revision/],
    [{ ...meta, checks: [{ id: "c", recipe: "forbidden-call" }] }, /meta\.checks\[0\]\.recipe/],
  ];
  for (const [value, expected] of cases) assert.match(metaProblems(value).join("; "), expected, JSON.stringify(value));
});
