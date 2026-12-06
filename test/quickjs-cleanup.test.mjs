import { test } from "node:test";
import assert from "node:assert/strict";
import { newQuickJSWASMModule } from "quickjs-emscripten";
import { refreshJobContextPointer } from "../bin/quickjs-memory-compat.js";

test("promise jobs that grow WASM memory dispose cleanly and leave the module reusable", async () => {
  const module = await newQuickJSWASMModule();
  // Different allocation histories, including a rejection and a second heap
  // growth. No SDK, bridge, host callbacks, or unresolved deferred handles.
  for (const [count, rejects] of [[150000, false], [300000, true], [500000, false], [1, false]]) {
    const runtime = module.newRuntime();
    refreshJobContextPointer(runtime);
    runtime.setMemoryLimit(128 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    const vm = runtime.newContext();
    try {
      const result = vm.unwrapResult(vm.evalCode(`Promise.resolve().then(() => {
        const a=[]; for(let i=0;i<${count};i++) a.push({i});
        globalThis.count=a.length;
        ${rejects ? "throw new Error('expected rejection');" : "return a.length;"}
      })`));
      try {
        while (runtime.hasPendingJob()) runtime.executePendingJobs(100).unwrap();
        const state = vm.getPromiseState(result);
        assert.equal(state.type, rejects ? "rejected" : "fulfilled");
        const handle = rejects ? state.error : state.value;
        try {
          if (rejects) assert.equal(vm.dump(handle).message, "expected rejection");
          else assert.equal(vm.getNumber(handle), count);
        } finally { handle.dispose(); }
        const countHandle = vm.unwrapResult(vm.evalCode("count"));
        try { assert.equal(vm.getNumber(countHandle), count); }
        finally { countHandle.dispose(); }
      } finally { result.dispose(); }
    } finally {
      try { vm.dispose(); } finally { runtime.dispose(); }
    }
  }
});
