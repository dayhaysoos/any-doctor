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
