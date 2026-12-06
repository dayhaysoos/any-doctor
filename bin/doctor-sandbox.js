import { boundedJson } from "./host-limits.js";
// Mandatory guest execution boundary for every doctor and fixture module.
// Doctor/fixture source is evaluated only in QuickJS. The host retains SDK
// authority; the guest gets copied JSON and a fixed set of SDK operations.
import { newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } from "quickjs-emscripten";
import { RECIPE_DEFINITIONS } from "./recipe-definitions.js";
import { refreshJobContextPointer } from "./quickjs-memory-compat.js";
import { DOCTOR_LIMITS as LIMITS, DoctorWorkBudget, readBoundedFile } from "./doctor-limits.js";
const MAX_REQUEST = LIMITS.requestBytes;
const MAX_RESPONSE = LIMITS.responseBytes;
const MAX_CALLS = 50000;
const METHODS = {
    files: ["list", "inventory", "read", "readMasked"],
    search: ["pattern", "rule", "rules"],
    analysis: ["bindings", "spans", "calls", "identity", "callIdentity", "valueAtPath",
        "valueDisposition", "resourceLifetime", "optionPresence", "consumers", "structures", "callIdentityBatch"],
    recipes: [...Object.values(RECIPE_DEFINITIONS).map(definition => definition.method), "batch"],
    report: ["finding", "narrowing"],
};
// One WASM instance per loader process (one doctor); each metadata, fixture,
// and doctor invocation gets a fresh runtime/context with no shared JS state.
let wasm;
let poisoned = false;
let reportBytes = 0;
let reportCount = 0;
let outputFailure;
let logBytes = 0;
let logCount = 0;
// The WebAssembly engine enforces maximum pages even when the interpreter's
// own malloc accounting undercounts strings/ArrayBuffers (upstream #271).
export async function createBoundedQuickJS() {
    const memory = new WebAssembly.Memory({ initial: 256, maximum: LIMITS.wasmBytes / 65536 });
    const module = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmMemory: memory }));
    if (module.getWasmMemory() !== memory)
        throw new Error("QuickJS: bounded memory was not installed");
    return { module, memory };
}
function timeoutMs() {
    var _a;
    // Guest computation only; host operations and the loader retain separate deadlines.
    const value = Number((_a = process.env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS) !== null && _a !== void 0 ? _a : LIMITS.evaluationMs);
    if (!Number.isInteger(value) || value < 10 || value > LIMITS.evaluationMs) {
        throw new Error("QuickJS timeout must be 10..30000 milliseconds");
    }
    return value;
}
function readModule(file) {
    return readBoundedFile(file, LIMITS.sourceBytes);
}
async function inGuest(run) {
    if (poisoned)
        throw new Error("QuickJS: runtime unavailable after cleanup failure");
    if (outputFailure)
        throw outputFailure;
    const duration = timeoutMs();
    const module = await (wasm !== null && wasm !== void 0 ? wasm : (wasm = createBoundedQuickJS().then(value => value.module)));
    const runtime = module.newRuntime();
    try {
        refreshJobContextPointer(runtime);
    }
    catch (error) {
        runtime.dispose();
        throw error;
    }
    runtime.setMemoryLimit(LIMITS.wasmBytes);
    runtime.setMaxStackSize(512 * 1024);
    let deadline = performance.now() + duration;
    const checkDeadline = Object.assign(() => {
        if (performance.now() >= deadline)
            throw new Error("QuickJS execution deadline exceeded");
    }, {
        host(work) {
            const started = performance.now();
            try {
                return work();
            }
            finally {
                deadline += performance.now() - started;
            }
        },
    });
    runtime.setInterruptHandler(() => performance.now() >= deadline);
    runtime.setModuleLoader(() => { throw new Error("QuickJS: imports are unavailable"); });
    const vm = runtime.newContext();
    let failure;
    try {
        installURL(vm);
        installConsole(vm);
        const result = run(vm, checkDeadline);
        checkDeadline();
        if (outputFailure)
            throw outputFailure;
        return result;
    }
    catch (error) {
        failure = error;
        if (error instanceof Error && [error.message, error.stack].some(value => typeof value === "string" && Buffer.byteLength(value) > LIMITS.diagnosticBytes)) {
            outputFailure = new Error("QuickJS diagnostic output limit exceeded");
            failure = outputFailure;
            throw outputFailure;
        }
        throw error;
    }
    finally {
        try {
            try {
                vm.dispose();
            }
            finally {
                runtime.dispose();
            }
        }
        catch {
            // Defense against unexpected teardown failures. Never reuse an aborted
            // WASM instance, including later fixtures in this loader process.
            poisoned = true;
            throw new Error(`${failure instanceof Error ? failure.message : "QuickJS execution failed"}; QuickJS cleanup failed; runtime disabled`);
        }
    }
}
// Guest conversions run inside QuickJS. Only a bounded primitive string crosses
// to stderr; guests cannot write protocol frames or obtain a Node console object.
function installConsole(vm) {
    const write = vm.newFunction("writeLog", (value) => {
        const text = vm.getString(value);
        if (outputFailure)
            return vm.newString(outputFailure.message);
        logBytes += Buffer.byteLength(text) + 1;
        if (logBytes > LIMITS.stderrBytes || ++logCount > MAX_CALLS) {
            outputFailure = new Error("QuickJS console output limit exceeded");
            return vm.newString(outputFailure.message);
        }
        process.stderr.write(text + "\n");
        return vm.newString("");
    });
    const factory = vm.unwrapResult(vm.evalCode(`
    ((string, GuestError) => write => {
      const log = (...args) => {
        let text = '';
        for (let i = 0; i < args.length; i++) {
          text += (i ? ' ' : '') + string(args[i]);
          if (text.length > ${LIMITS.stderrBytes}) {
            // Send only enough to trip the sticky host budget.
            write('x'.repeat(${LIMITS.stderrBytes + 1}));
            throw new GuestError('QuickJS console output limit exceeded');
          }
        }
        const error = write(text);
        if (error) throw new GuestError(error);
      };
      return {log, info: log, warn: log, error: log, debug: log};
    })(String, Error)
  `));
    try {
        const console = vm.unwrapResult(vm.callFunction(factory, vm.undefined, write));
        try {
            vm.setProp(vm.global, "console", console);
        }
        finally {
            console.dispose();
        }
    }
    finally {
        factory.dispose();
        write.dispose();
    }
}
// Deepgram uses URL parsing (not network I/O). This intentionally small,
// read-only adapter returns JSON data; it never exposes a host URL instance.
// It is not a complete mutable WHATWG URL/URLSearchParams implementation.
function installURL(vm) {
    const parseURL = vm.newFunction("parseURL", (input, base) => {
        try {
            if (vm.typeof(input) !== "string" || vm.typeof(base) !== "string")
                throw new Error("URL must be a string");
            const text = vm.getString(input), origin = vm.getString(base);
            if (Buffer.byteLength(text) + Buffer.byteLength(origin) > MAX_REQUEST)
                throw new Error("URL input limit exceeded");
            const url = new URL(text, origin || undefined);
            return vm.newString(JSON.stringify({ value: {
                    href: url.href, origin: url.origin, protocol: url.protocol, host: url.host,
                    hostname: url.hostname, port: url.port, pathname: url.pathname,
                    search: url.search, hash: url.hash, username: url.username, password: url.password,
                    entries: [...url.searchParams],
                } }));
        }
        catch {
            return vm.newString(JSON.stringify({ error: "Invalid URL" }));
        }
    });
    const factory = vm.unwrapResult(vm.evalCode(`
    ((parse, GuestError, string) => parseURL => class URL {
      constructor(input, base) {
        const response = parse(parseURL(string(input), base === undefined ? '' : string(base)));
        if (response.error) throw new GuestError(response.error);
        const { entries, ...fields } = response.value;
        Object.assign(this, fields);
        this.searchParams = {
          get: name => entries.find(pair => pair[0] === string(name))?.[1] ?? null,
          has: name => entries.some(pair => pair[0] === string(name)),
          getAll: name => entries.filter(pair => pair[0] === string(name)).map(pair => pair[1]),
          entries: () => entries.map(pair => [...pair])[Symbol.iterator](),
          [Symbol.iterator]: () => entries.map(pair => [...pair])[Symbol.iterator](),
        };
      }
      toString() { return this.href; }
      toJSON() { return this.href; }
    })(JSON.parse, TypeError, String)
  `));
    try {
        const url = vm.unwrapResult(vm.callFunction(factory, vm.undefined, parseURL));
        try {
            vm.setProp(vm.global, "URL", url);
        }
        finally {
            url.dispose();
        }
    }
    finally {
        factory.dispose();
        parseURL.dispose();
    }
}
// Pump only jobs owned by the interpreter. There are no external asynchronous
// guest capabilities: a pending promise with no jobs cannot ever complete.
function settle(vm, value, checkDeadline) {
    for (;;) {
        checkDeadline();
        const state = vm.getPromiseState(value);
        if (state.type === "fulfilled")
            return state.notAPromise ? state.value.dup() : state.value;
        if (state.type === "rejected") {
            try {
                throw new Error("QuickJS: " + JSON.stringify(vm.dump(state.error)));
            }
            finally {
                state.error.dispose();
            }
        }
        if (!vm.runtime.hasPendingJob())
            throw new Error("QuickJS: unresolved promise");
        const jobs = vm.runtime.executePendingJobs(100);
        if (jobs.error) {
            try {
                throw new Error("QuickJS: " + JSON.stringify(vm.dump(jobs.error)));
            }
            finally {
                jobs.error.dispose();
            }
        }
    }
}
function evaluate(vm, source, checkDeadline) {
    const result = vm.unwrapResult(vm.evalCode(source, "doctor.mjs", { type: "module" }));
    try {
        return settle(vm, result, checkDeadline);
    }
    finally {
        result.dispose();
    }
}
// Capture JSON serialization before guest code can replace its globals. No
// guest objects, getters, callbacks, or exceptions become host JS objects.
function serializer(vm, maxBytes) {
    return vm.unwrapResult(vm.evalCode(`((stringify, GuestError) => value => {
    const text = stringify({ value });
    if (text.length > ${maxBytes}) throw new GuestError('QuickJS exported data limit exceeded');
    return text;
  })(JSON.stringify, Error)`));
}
function copyOut(vm, stringify, value, maxBytes) {
    const json = vm.unwrapResult(vm.callFunction(stringify, vm.undefined, value));
    try {
        const text = vm.getString(json);
        if (Buffer.byteLength(text) > maxBytes)
            throw new Error("QuickJS exported data limit exceeded");
        return JSON.parse(text).value;
    }
    finally {
        json.dispose();
    }
}
export async function loadSandboxedFixtures(file) {
    const source = readModule(file);
    return inGuest((vm, checkDeadline) => {
        const stringify = serializer(vm, LIMITS.fixtureBytes);
        try {
            const exports = evaluate(vm, source, checkDeadline);
            try {
                const fixtures = vm.getProp(exports, "fixtures");
                try {
                    return copyOut(vm, stringify, fixtures, LIMITS.fixtureBytes);
                }
                finally {
                    fixtures.dispose();
                }
            }
            finally {
                exports.dispose();
            }
        }
        finally {
            stringify.dispose();
        }
    });
}
export async function loadSandboxedDoctor(file) {
    // Capture once: metadata and executions use identical source bytes.
    const source = readModule(file);
    const meta = await inGuest((vm, checkDeadline) => {
        const stringify = serializer(vm, LIMITS.metadataBytes);
        try {
            const exports = evaluate(vm, source, checkDeadline);
            try {
                const doctor = vm.getProp(exports, "doctor");
                try {
                    if (vm.typeof(doctor) !== "function")
                        throw new Error("doctor program must export doctor(ctx)");
                }
                finally {
                    doctor.dispose();
                }
                const value = vm.getProp(exports, "meta");
                try {
                    return copyOut(vm, stringify, value, LIMITS.metadataBytes);
                }
                finally {
                    value.dispose();
                }
            }
            finally {
                exports.dispose();
            }
        }
        finally {
            stringify.dispose();
        }
    });
    return {
        meta,
        async doctor(ctx) {
            const restoreReports = guardReports(ctx);
            try {
                await inGuest((vm, checkDeadline) => {
                    const guestCtx = bridge(vm, ctx, checkDeadline);
                    try {
                        const exports = evaluate(vm, source, checkDeadline);
                        try {
                            const doctor = vm.getProp(exports, "doctor");
                            try {
                                const result = vm.unwrapResult(vm.callFunction(doctor, vm.undefined, guestCtx));
                                try {
                                    const state = vm.getPromiseState(result);
                                    if (state.type === "fulfilled") {
                                        if (!state.notAPromise)
                                            state.value.dispose();
                                        if (state.notAPromise)
                                            throw new Error("doctor() must be async");
                                    }
                                    else if (state.type === "rejected")
                                        state.error.dispose();
                                    settle(vm, result, checkDeadline).dispose();
                                }
                                finally {
                                    result.dispose();
                                }
                            }
                            finally {
                                doctor.dispose();
                            }
                        }
                        finally {
                            exports.dispose();
                        }
                    }
                    finally {
                        guestCtx.dispose();
                    }
                });
            }
            finally {
                restoreReports();
            }
        },
    };
}
// The SDK's recipes call ctx.report internally. Meter that shared sink so
// batching and verification fixtures cannot bypass the loader-wide allowance.
function guardReports(ctx) {
    const finding = ctx.report.finding, narrowing = ctx.report.narrowing;
    const charge = (value) => {
        if (outputFailure)
            throw outputFailure;
        const bytes = Buffer.byteLength(boundedJson(value, LIMITS.reportBytes));
        reportBytes += bytes;
        if (++reportCount > LIMITS.reportCount || reportBytes > LIMITS.reportBytes) {
            outputFailure = new Error("QuickJS report output limit exceeded");
            throw outputFailure;
        }
    };
    ctx.report.finding = value => { charge(value); finding(value); };
    ctx.report.narrowing = value => { charge(value); narrowing(value); };
    return () => { ctx.report.finding = finding; ctx.report.narrowing = narrowing; };
}
function bridge(vm, ctx, checkDeadline) {
    var _a;
    // The bridge authorizes source inventory entries only, including test and
    // generated evidence. Arbitrary files such as .env are not exposed.
    const allowedFiles = new Set(ctx.files.inventory().files.map(entry => entry.file));
    const requireFile = (file) => {
        if (typeof file !== "string" || !allowedFiles.has(file)) {
            throw new Error("QuickJS: file outside source inventory");
        }
    };
    const methods = new Map();
    for (const [group, names] of Object.entries(METHODS)) {
        const object = ctx[group];
        for (const name of names) {
            const method = (_a = Object.getOwnPropertyDescriptor(object, name)) === null || _a === void 0 ? void 0 : _a.value;
            if (typeof method !== "function")
                throw new Error(`QuickJS: missing SDK operation ${group}.${name}`);
            methods.set(`${group}.${name}`, (...args) => {
                if (group === "analysis" || group === "recipes" || (group === "files" && ["read", "readMasked"].includes(name)))
                    requireFile(args[0]);
                if (group === "report") {
                    const finding = args[0];
                    requireFile(finding === null || finding === void 0 ? void 0 : finding.file);
                    if (name === "finding" && (!Number.isInteger(finding === null || finding === void 0 ? void 0 : finding.line) || Number(finding === null || finding === void 0 ? void 0 : finding.line) < 1)) {
                        throw new Error("QuickJS: invalid finding line");
                    }
                }
                const value = method.apply(object, args);
                if (group === "files" && name === "list")
                    return value.filter(file => allowedFiles.has(file));
                return value;
            });
        }
    }
    methods.set("analysis.available", () => ctx.analysis.available);
    const work = new DoctorWorkBudget();
    let failure;
    const rpc = vm.newFunction("sdk", (operation, encodedArgs) => {
        try {
            if (failure)
                throw failure;
            if (outputFailure)
                throw outputFailure;
            checkDeadline();
            if (vm.typeof(operation) !== "string" || vm.typeof(encodedArgs) !== "string")
                throw new Error("invalid SDK request");
            const name = vm.getString(operation);
            const json = vm.getString(encodedArgs);
            const bytes = Buffer.byteLength(json);
            if (bytes > MAX_REQUEST) {
                outputFailure = failure = new Error("QuickJS request limit exceeded");
                throw failure;
            }
            const method = methods.get(name);
            if (!method)
                throw new Error("QuickJS: unavailable SDK operation");
            const args = JSON.parse(json);
            if (!Array.isArray(args) || args.length > 4)
                throw new Error("invalid SDK arguments");
            const scope = typeof args[0] === "string" && allowedFiles.has(args[0]) ? args[0] : "";
            const batch = name === "analysis.callIdentityBatch" || name === "recipes.batch";
            if (batch && (!Array.isArray(args[1]) || args[1].length > LIMITS.batchItems)) {
                outputFailure = new Error("QuickJS batch item limit exceeded");
                throw outputFailure;
            }
            try {
                work.charge(scope, bytes, 0, batch && Array.isArray(args[1]) ? Math.max(1, args[1].length) : 1);
            }
            catch (error) {
                outputFailure = error instanceof Error ? error : new Error("QuickJS work limit exceeded");
                throw outputFailure;
            }
            const response = checkDeadline.host(() => boundedJson({ value: method(...args) }, MAX_RESPONSE));
            const responseSize = Buffer.byteLength(response);
            try {
                work.charge(scope, 0, responseSize, 0);
            }
            catch (error) {
                outputFailure = error instanceof Error ? error : new Error("QuickJS work limit exceeded");
                throw outputFailure;
            }
            checkDeadline();
            return vm.newString(response);
        }
        catch (error) {
            if (error instanceof Error && error.message.includes("host resource limit exceeded:"))
                outputFailure = failure = error;
            return vm.newString(JSON.stringify({ error: error instanceof Error ? error.message : "SDK operation failed" }));
        }
    });
    // The factory and wrappers themselves live inside QuickJS. Their Function
    // constructors lead only to guest globals; rpc exposes no Node reference.
    const factory = vm.unwrapResult(vm.evalCode(`
    ((parse, stringify, freeze, defineProperty, GuestError) => (rpc, root) => {
      const call = (name, args) => {
        const response = parse(rpc(name, stringify(args)));
        if (response.error !== undefined) throw new GuestError(response.error);
        return response.value;
      };
      const ctx = { root };
      const methods = ${JSON.stringify(METHODS)};
      for (const group of Object.keys(methods)) {
        const object = {};
        for (const name of methods[group]) object[name] = (...args) => call(group + "." + name, args);
        if (group === "analysis") defineProperty(object, "available", { get: () => call("analysis.available", []) });
        ctx[group] = freeze(object);
      }
      return freeze(ctx);
    })(JSON.parse, JSON.stringify, Object.freeze, Object.defineProperty, Error)
  `));
    const root = vm.newString(ctx.root);
    try {
        return vm.unwrapResult(vm.callFunction(factory, vm.undefined, rpc, root));
    }
    finally {
        root.dispose();
        factory.dispose();
        rpc.dispose();
    }
}
