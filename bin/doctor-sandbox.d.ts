import type { QuickJSWASMModule } from "quickjs-emscripten";
import type { DoctorModule } from "./certify.js";
export declare function createBoundedQuickJS(): Promise<{
    module: QuickJSWASMModule;
    memory: WebAssembly.Memory;
}>;
export declare function loadSandboxedFixtures(file: string): Promise<unknown>;
export declare function loadSandboxedDoctor(file: string): Promise<DoctorModule>;
