// Source authorization at its own interface: no QuickJS, no child process.
// The SDK behind it is replaced by a recording double that would hand back
// outside files if asked; the assertions are about what authorization lets
// through, never about the double's own answers. The end-to-end proof that the
// real runner uses this module lives in quickjs-boundary and quickjs-limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { authorizeSdk } from "../bin/source-authorization.js";
import { buildCtx } from "../bin/sdk.js";

const INSIDE = "src/app.ts";
const OUTSIDE = ["secrets.json", ".env", "../outside.ts", "/etc/hosts", "node_modules/pkg/index.ts", "src/missing.ts", "SRC/APP.TS", "src/app.ts/", "./src/app.ts"];

// The real SDK object supplies the operation names; every function on it is
// swapped for a double that records its arguments and answers with a mix of
// inventory and outside files.
function recordingCtx(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-authorization-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, INSIDE), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "secrets.json"), '{"k":"CANARY_JSON"}\n');
  const { ctx } = buildCtx(root);
  const calls = [];
  const names = {};
  for (const group of ["files", "search", "analysis", "recipes", "report"]) {
    names[group] = [];
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(ctx[group]))) {
      if (typeof descriptor.value !== "function") continue;
      names[group].push(name);
      if (group === "files" && name === "inventory") continue; // the real inventory defines the authorized set
      ctx[group][name] = (...args) => {
        calls.push({ operation: `${group}.${name}`, args });
        if (group === "files" && name === "list") return [INSIDE, ...OUTSIDE];
        if (group === "search") return [{ file: INSIDE, text: "inside" }, ...OUTSIDE.map(file => ({ file, text: "CANARY_MATCH" })), { text: "CANARY_NO_FILE" }];
        return { answered: `${group}.${name}` };
      };
    }
  }
  return { ctx, calls, names };
}

const argumentsFor = (operation, file) =>
  operation.startsWith("report.") ? [{ rule: "r", check: "r", reason: "provider-failure", file, line: 1 }]
    : operation.startsWith("files.list") ? [[".ts"]]
    : operation.startsWith("search.") ? ["$A"]
    : [file, [], {}, {}];

test("the guest-callable operations are exactly the SDK's methods", t => {
  const { ctx, names } = recordingCtx(t);
  const sdk = authorizeSdk(ctx);
  for (const group of Object.keys(names)) {
    assert.deepEqual([...sdk.groups[group]].sort(), [...names[group]].sort(), group);
  }
  assert.deepEqual(Object.keys(sdk.groups).sort(), Object.keys(names).sort());
  assert.equal(sdk.operation("files.stat"), undefined);
  assert.equal(sdk.operation("constructor"), undefined);
  assert.equal(sdk.operation("files.__proto__"), undefined);
});

test("no operation is asked about, or answers with, a file outside the source inventory", t => {
  const { ctx, calls } = recordingCtx(t);
  const sdk = authorizeSdk(ctx);
  let checked = 0;
  for (const [group, names] of Object.entries(sdk.groups)) {
    for (const name of names) {
      const operation = `${group}.${name}`;
      if (operation === "files.inventory") continue;
      for (const outside of OUTSIDE) {
        calls.length = 0;
        let answer;
        try { answer = sdk.operation(operation).invoke(argumentsFor(operation, outside)); }
        catch (error) {
          assert.match(error.message, /outside source inventory/, operation);
          assert.deepEqual(calls, [], `${operation} reached the SDK with ${outside}`);
          checked++;
          continue;
        }
        // Operations that name no file may run, but nothing outside may come back.
        assert.ok(group === "search" || operation === "files.list", `${operation} accepted ${outside}`);
        const text = JSON.stringify(answer);
        assert.doesNotMatch(text, /CANARY/, operation);
        for (const file of OUTSIDE) assert.ok(!text.includes(JSON.stringify(file)), `${operation} returned ${file}`);
        assert.ok(text.includes(INSIDE), `${operation} lost the inventory file`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 20 * OUTSIDE.length, `only ${checked} cases ran`);
});

test("an inventory file reaches every operation that names one", t => {
  const { ctx, calls } = recordingCtx(t);
  const sdk = authorizeSdk(ctx);
  for (const [group, names] of Object.entries(sdk.groups)) {
    for (const name of names) {
      const operation = `${group}.${name}`;
      if (group === "search" || group === "files" && (name === "list" || name === "inventory")) continue;
      calls.length = 0;
      const args = argumentsFor(operation, INSIDE);
      assert.deepEqual(sdk.operation(operation).invoke(args), { answered: operation });
      assert.deepEqual(calls, [{ operation, args }]);
    }
  }
  assert.deepEqual(sdk.operation("files.inventory").invoke([]).files, [{ file: INSIDE, role: "authored" }]);
});

test("file arguments that are not inventory strings are refused before the SDK runs", t => {
  const { ctx, calls } = recordingCtx(t);
  const sdk = authorizeSdk(ctx);
  for (const value of [undefined, null, 0, true, [INSIDE], { file: INSIDE }, { toString: () => INSIDE }, ""]) {
    assert.throws(() => sdk.operation("files.read").invoke([value]), /outside source inventory/);
    assert.throws(() => sdk.operation("analysis.calls").invoke([value]), /outside source inventory/);
    assert.throws(() => sdk.operation("report.finding").invoke([{ file: value, line: 1 }]), /outside source inventory/);
    assert.throws(() => sdk.operation("report.narrowing").invoke([{ file: value }]), /outside source inventory/);
  }
  for (const record of [undefined, null, "src/app.ts", 7, []]) {
    assert.throws(() => sdk.operation("report.finding").invoke([record]), /outside source inventory/);
  }
  assert.deepEqual(calls, []);
});

test("listing accepts source extensions only, and refuses the rest loudly", t => {
  const { ctx, calls } = recordingCtx(t);
  const sdk = authorizeSdk(ctx);
  const list = sdk.operation("files.list");
  assert.deepEqual(list.invoke([]), [INSIDE]);
  assert.deepEqual(list.invoke([[".ts", "tsx", ".cjs"]]), [INSIDE]);
  const reached = calls.length;
  for (const extensions of [[".env"], [".json"], [".md"], [""], [".ts", ".yaml"], ".ts", [7], [[".ts"]]]) {
    assert.throws(() => list.invoke([extensions]), /extension outside source inventory.*\.ts, \.tsx/, JSON.stringify(extensions));
  }
  assert.equal(calls.length, reached, "a refused listing must not reach the SDK");
});

test("only the batch operations are marked for item accounting, and work is charged to inventory files", t => {
  const { ctx } = recordingCtx(t);
  const sdk = authorizeSdk(ctx);
  const batches = Object.entries(sdk.groups).flatMap(([group, names]) => names.map(name => `${group}.${name}`))
    .filter(name => sdk.operation(name).batch);
  assert.deepEqual(batches.sort(), ["analysis.callIdentityBatch", "recipes.batch"]);
  assert.equal(sdk.scopeOf([INSIDE, []]), INSIDE);
  assert.equal(sdk.scopeOf(["secrets.json"]), "");
  assert.equal(sdk.scopeOf([{ file: INSIDE }]), "");
  assert.equal(sdk.scopeOf([]), "");
});
