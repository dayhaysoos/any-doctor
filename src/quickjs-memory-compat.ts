import type { QuickJSRuntime } from "quickjs-emscripten";

// Scoped compatibility fix for quickjs-emscripten-core 0.32.0, issue #240:
// executePendingJobs reads its context out-pointer after guest allocations can
// grow WASM memory and detach the original Int32Array. Reading undefined makes
// the bindings create an extra context that leaks and aborts runtime disposal.
// Refresh just this out-pointer view; do not pump guest jobs during cleanup or
// suppress assertions. Remove when a tested upstream release includes #248.
// https://github.com/justjake/quickjs-emscripten/pull/248
// This uses private binding internals, so it is a version-pinned compatibility seam,
// not a supported upstream API. Keep the dependency pinned and the regression
// tests mandatory on any upgrade. Unexpected layouts must fail initialization.
export function refreshJobContextPointer(runtime: QuickJSRuntime): void {
  type Pointer = { value: { ptr: number; typedArray: Int32Array } };
  const internal = runtime as unknown as {
    module: { HEAPU8: Uint8Array };
    memory: { newMutablePointerArray: (length: number) => Pointer };
  };
  if (!(internal.module?.HEAPU8 instanceof Uint8Array) ||
      typeof internal.memory?.newMutablePointerArray !== "function") {
    throw new Error("QuickJS: unsupported memory binding layout");
  }
  const memory = internal.memory;
  const allocate = memory.newMutablePointerArray.bind(memory);
  memory.newMutablePointerArray = length => {
    const allocation = allocate(length);
    const { ptr } = allocation.value;
    let view = allocation.value.typedArray;
    Object.defineProperty(allocation.value, "typedArray", {
      get() {
        const buffer = internal.module.HEAPU8.buffer;
        if (view.buffer !== buffer) view = new Int32Array(buffer, ptr, length);
        return view;
      },
    });
    return allocation;
  };
}
