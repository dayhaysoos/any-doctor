import { test } from "node:test";
import assert from "node:assert/strict";
// The runtime-denial mapper decides what the refusal line names for an
// evading doctor; Node's phrasings vary across versions. Pure functions —
// tested in-process.
const { deniedByPermissionModel, denialCapability } = await import("../bin/runner.js");

test("denial mapper: Node's denial phrasings are recognized across versions", () => {
  assert.ok(deniedByPermissionModel("Error [ErrAccessDenied]: The operation was not allowed"));
  assert.ok(deniedByPermissionModel("Error: Access to this API has been restricted. Use --allow-fs-write to manage permissions."));
  assert.ok(deniedByPermissionModel("something went wrong: not allowed by the permission model"));
  assert.equal(deniedByPermissionModel("SyntaxError: unexpected token"), false);
});

test("denial mapper: the refusal names the capability the flag hints at", () => {
  assert.equal(denialCapability("Use --allow-fs-write to manage permissions."), "file write");
  assert.equal(denialCapability("Use --allow-child-process to manage permissions."), "subprocess");
  assert.equal(denialCapability("Use --allow-worker to manage permissions."), "worker");
  assert.equal(denialCapability("Use --allow-addon to manage permissions."), "native addon");
  assert.equal(denialCapability("no hint at all"), "forbidden capability");
});

// The flags the runner starts its loader with, on a real child of this
// runtime. The host process they restrict is trusted code; this is the layer
// behind QuickJS, and it must exist on every supported Node line, including
// the 20 line where the model has its experimental name.
test("the loader's permission flags deny writes and subprocesses and allow reads, on this runtime", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { permissionArgs, permissionFlag } = await import("../bin/runner.js");
  assert.notEqual(await permissionFlag(), null, `Node ${process.versions.node} has a permission model under one of its two names`);

  const repo = fileURLToPath(new URL("..", import.meta.url));
  const inside = fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-permission-"));
  const outside = path.join(repo, "node_modules", `.permission-probe-${process.pid}`);
  t.after(() => { fs.rmSync(inside, { recursive: true, force: true }); fs.rmSync(outside, { force: true }); });
  const readable = path.join(repo, "package.json");
  const probe = `
    const fs = require("node:fs"), { spawnSync } = require("node:child_process");
    const attempt = (act) => { try { act(); return "allowed"; } catch (error) { return error.code; } };
    const [readable, inside, outside] = process.argv.slice(1);
    console.log(JSON.stringify({
      read: attempt(() => fs.readFileSync(readable, "utf8")),
      writeInside: attempt(() => fs.writeFileSync(inside, "x")),
      writeOutside: attempt(() => fs.writeFileSync(outside, "x")),
      subprocess: attempt(() => { const r = spawnSync(process.execPath, ["-e", "0"]); if (r.error) throw r.error; }),
    }));`;
  const run = (flags) => {
    const child = spawnSync(process.execPath, [...flags, "-e", probe, readable, path.join(inside, "written.txt"), outside], { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stderr, "", "the flags add nothing to the loader's stderr");
    return JSON.parse(child.stdout);
  };

  assert.deepEqual(run([]), { read: "allowed", writeInside: "allowed", writeOutside: "allowed", subprocess: "allowed" }, "without the flags the probe can do all four");
  fs.rmSync(path.join(inside, "written.txt")); fs.rmSync(outside);

  assert.deepEqual(run(await permissionArgs(false)), { read: "allowed", writeInside: "ERR_ACCESS_DENIED", writeOutside: "ERR_ACCESS_DENIED", subprocess: "ERR_ACCESS_DENIED" }, "a scan may only read");
  assert.equal(fs.existsSync(path.join(inside, "written.txt")), false);
  assert.equal(fs.existsSync(outside), false);

  assert.deepEqual(run(await permissionArgs(true)), { read: "allowed", writeInside: "allowed", writeOutside: "ERR_ACCESS_DENIED", subprocess: "ERR_ACCESS_DENIED" }, "verify may also write under the temp directory");
  assert.equal(fs.existsSync(outside), false);
});
