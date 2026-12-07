import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { fileURLToPath } from "url";
import { Cause, Effect, Exit, Schema } from "effect";
import { fixturesPathFor, inertData, inertText, modeArgs, RESULT_SENTINEL, SCAFFOLD_TODO, SEARCH_RESULT } from "./contract.js";
import { scanCapabilities } from "./capabilities.js";
import { analysisStatus } from "./analysis.js";
import { unsafeRefusalLine } from "./report.js";
import { acquireAnalysis } from "./analysis-supervisor.js";
import { StringDecoder } from "node:string_decoder";
import { CHILD_CWD, DOCTOR_LIMITS as LIMITS, quickjsEnvironment, readBoundedFile } from "./doctor-limits.js";
// The Runner: the single owner of the doctor-loader protocol. Everything
// that executes a doctor program — run, verify, meta, count — crosses this
// interface: the argv shapes (built from a Mode value), the sentinel
// framing, the timeout policy, and the typed failures. The parent side of
// Confinement lives here too (permission flags, the runtime-denial
// mapping); the Engine and the search host sit behind their own modules.
export class ProgramMissing extends Schema.TaggedError()("ProgramMissing", {
    programPath: Schema.String,
}) {
}
export class FixturesMissing extends Schema.TaggedError()("FixturesMissing", {
    programPath: Schema.String,
    fixturesPath: Schema.String,
}) {
}
export class ScaffoldIncomplete extends Schema.TaggedError()("ScaffoldIncomplete", {
    filePath: Schema.String,
}) {
}
export class DoctorCrashed extends Schema.TaggedError()("DoctorCrashed", {
    programPath: Schema.String,
    detail: Schema.String,
}) {
}
export class NoFramedResult extends Schema.TaggedError()("NoFramedResult", {
    programPath: Schema.String,
    stdout: Schema.String,
}) {
}
// The doctor references capabilities no doctor legitimately has (network,
// file writes, subprocesses, imports). This is a hard refuse: every execution
// path (run, verify, meta, count) passes through it, and there is no override.
// The typed error carries the capability set, so callers render the refusal
// from it — nobody re-scans to re-derive what this already knows.
export class DoctorUnsafe extends Schema.TaggedError()("DoctorUnsafe", {
    programPath: Schema.String,
    capabilities: Schema.Array(Schema.String),
    findings: Schema.Array(Schema.String),
}) {
}
export function isRunnerError(e) {
    return e instanceof ProgramMissing || e instanceof FixturesMissing || e instanceof ScaffoldIncomplete
        || e instanceof DoctorCrashed || e instanceof NoFramedResult || e instanceof DoctorUnsafe;
}
export function describeRunnerError(e) {
    switch (e._tag) {
        case "ProgramMissing": return "no such doctor program: " + e.programPath;
        case "FixturesMissing": return "no fixtures found for this doctor — expected " + e.fixturesPath;
        case "ScaffoldIncomplete": return "unfinished scaffold placeholder in " + e.filePath
            + " — replace every " + SCAFFOLD_TODO + " marker before running or verifying";
        case "DoctorCrashed": return "doctor crashed:\n" + e.detail;
        case "NoFramedResult": return "doctor produced no framed result — stdout was:\n" + e.stdout;
        case "DoctorUnsafe": return "\ud83d\uded1 " + unsafeRefusalLine(path.basename(e.programPath), e.capabilities)
            + "\n  " + e.findings.join("\n  ");
    }
}
// One line for listings — the broken-doctor warnings and failure parts —
// where the full detail belongs to describeRunnerError's renderers. Lives
// beside the error taxonomy so rendering rules for one type stay in one
// place.
export function causeSummaryLine(e) {
    if (e === undefined)
        return "invalid meta";
    if (e._tag === "DoctorCrashed")
        return e.detail.split("\n")[0];
    return describeRunnerError(e).split("\n")[0];
}
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const META_TIMEOUT_MS = 30 * 1000;
// Feature probe, run once per process: which name does this runtime give the
// permission model? Node 22.13 and later call it --permission; the Node 20
// line has the same model as --experimental-permission. QuickJS isolation
// applies regardless of this host defense. Exported so tests gate on the same
// answer the runner uses — no copied probes.
const PERMISSION_FLAGS = ["--permission", "--experimental-permission"];
function accepts(flag) {
    return new Promise((resolve) => {
        const child = spawn(process.execPath, [flag, "-e", "0"], { stdio: "ignore", env: quickjsEnvironment(), cwd: CHILD_CWD });
        child.on("error", () => resolve(false));
        child.on("close", (code) => resolve(code === 0));
    });
}
export function permissionFlag() {
    return (probe !== null && probe !== void 0 ? probe : (probe = (async () => {
        for (const flag of PERMISSION_FLAGS)
            if (await accepts(flag))
                return flag;
        return null;
    })()));
}
export function supportsPermissionModel() {
    return permissionFlag().then((flag) => flag !== null);
}
let probe;
// Defense in depth for the trusted Node host. Guest code only runs in QuickJS.
// Verify additionally needs temporary writes to seed and clean up fixtures.
// The experimental name would otherwise announce itself on the loader's
// stderr, which carries the doctor's diagnostics.
const PERMISSION_OPTIONS = ["--allow-fs-read=*", "--disable-warning=SecurityWarning", "--disable-warning=ExperimentalWarning"];
// Exported so the loader tests can spawn children in exactly the
// configuration production creates — no fictional flag sets.
export async function permissionArgs(allowTmpWrites) {
    try {
        const flag = await permissionFlag();
        if (flag === null)
            return [];
        return allowTmpWrites ? [flag, ...PERMISSION_OPTIONS, `--allow-fs-write=${os.tmpdir()}`] : [flag, ...PERMISSION_OPTIONS];
    }
    catch {
        return [];
    }
}
// Exported with its table: Node's denial phrasings vary across versions,
// and what the refusal line names for an evading doctor depends on this
// mapping — it deserves direct tests, not coverage by e2e accident.
export function deniedByPermissionModel(stderr) {
    return /ErrAccessDenied|not allowed by the permission model|access to this api has been restricted/i.test(stderr);
}
export function denialCapability(stderr) {
    if (/--allow-fs-write/i.test(stderr))
        return "file write";
    if (/--allow-child-process/i.test(stderr))
        return "subprocess";
    if (/--allow-worker/i.test(stderr))
        return "worker";
    if (/--allow-addon/i.test(stderr))
        return "native addon";
    return "forbidden capability";
}
function spawnLoader(programPath, mode, timeoutMs, nodeFlags, signal) {
    const loader = fileURLToPath(new URL("doctor-loader.mjs", import.meta.url));
    const child = spawn(process.execPath, [...nodeFlags, loader, ...modeArgs(mode, programPath)], {
        stdio: ["pipe", "pipe", "pipe", "pipe"],
        timeout: timeoutMs,
        env: quickjsEnvironment(),
        cwd: CHILD_CWD,
    });
    return collectLoaderOutput(child, mode, signal);
}
// The bounded transport accepts a child, never guest source or a loader override.
// Tests can exercise raw pipe failures without enabling Node execution of doctors.
export function collectLoaderOutput(child, mode, signal) {
    const lease = acquireAnalysis();
    const controller = new AbortController();
    return new Promise((resolve) => {
        var _a, _b, _c, _d;
        let stdout = "";
        let stderr = "";
        let failure;
        let pending = "";
        let stdoutBytes = 0, stderrBytes = 0, requestBytes = 0, responseBytes = 0, lineBytes = 0;
        const outDecoder = new StringDecoder("utf8"), errDecoder = new StringDecoder("utf8"), requestDecoder = new StringDecoder("utf8");
        const refuse = (reason, prefix = "doctor output limit exceeded: ") => {
            var _a;
            if (failure)
                return;
            failure = prefix + reason;
            stdout = "";
            stderr = "";
            pending = "";
            (_a = child.stdin) === null || _a === void 0 ? void 0 : _a.destroy();
            child.kill("SIGKILL");
            controller.abort();
        };
        const abort = () => refuse("cancelled");
        signal === null || signal === void 0 ? void 0 : signal.addEventListener("abort", abort, { once: true });
        if (signal === null || signal === void 0 ? void 0 : signal.aborted)
            abort();
        (_a = child.stdout) === null || _a === void 0 ? void 0 : _a.on("data", (c) => {
            if (failure)
                return;
            if ((stdoutBytes += c.length) > LIMITS.stdoutBytes)
                return refuse("stdout");
            stdout += outDecoder.write(c);
        });
        (_b = child.stderr) === null || _b === void 0 ? void 0 : _b.on("data", (c) => {
            if (failure)
                return;
            if ((stderrBytes += c.length) > LIMITS.stderrBytes)
                return refuse("stderr");
            stderr += errDecoder.write(c);
        });
        (_c = child.stdin) === null || _c === void 0 ? void 0 : _c.on("error", () => { }); // The child may close with a response queued.
        // fd 3 carries ctx.search requests; the search host answers on stdin.
        // One request is answered at a time and one response is in flight:
        //   idle      -> nothing outstanding
        //   answering -> a request is with the host; the loader is blocked reading
        //                stdin, so anything more on fd 3 is pipelining
        //   draining  -> the response is written but the stream has not reported
        //                it flushed. The loader may already hold all of it and ask
        //                again, because the flush callback and the next request are
        //                separate events whose order the platform does not fix. At
        //                most one complete request waits here for the flush.
        let state = "idle";
        const dispatch = () => {
            const nl = pending.indexOf("\n");
            if (nl === -1)
                return;
            if (nl !== pending.length - 1)
                return refuse("pipelined host request");
            const line = pending.slice(0, nl);
            pending = "";
            state = "answering";
            lease.supervisor.request(line, mode, controller.signal).then(response => {
                var _a;
                if (failure || controller.signal.aborted)
                    return;
                if (response === null) {
                    state = "idle";
                    return;
                }
                const bytes = Buffer.byteLength(response) + Buffer.byteLength(SEARCH_RESULT) + 1;
                if (bytes > LIMITS.responseBytes || (responseBytes += bytes) > LIMITS.scanResponseBytes)
                    return refuse("host response");
                state = "draining";
                (_a = child.stdin) === null || _a === void 0 ? void 0 : _a.write(SEARCH_RESULT + response + "\n", () => {
                    if (failure)
                        return;
                    state = "idle";
                    dispatch();
                });
            }, error => refuse(error instanceof Error ? error.message : "analysis worker failed", ""));
        };
        (_d = child.stdio[3]) === null || _d === void 0 ? void 0 : _d.on("data", (c) => {
            if (failure)
                return;
            if (state === "answering")
                return refuse("pipelined host request");
            if ((requestBytes += c.length) > LIMITS.scanRequestBytes)
                return refuse("host request total");
            for (const byte of c) {
                if (byte === 10)
                    lineBytes = 0;
                else if (++lineBytes > LIMITS.requestBytes)
                    return refuse("host request frame");
            }
            pending += requestDecoder.write(c);
            if (state === "idle")
                return dispatch();
            const nl = pending.indexOf("\n");
            if (nl !== -1 && nl !== pending.length - 1)
                return refuse("pipelined host request");
        });
        child.on("error", () => resolve({ status: null, stdout, stderr: stderr + "(loader failed to start)" }));
        child.once("close", () => { controller.abort(); signal === null || signal === void 0 ? void 0 : signal.removeEventListener("abort", abort); });
        child.on("close", (status) => resolve(failure
            ? { status: 1, stdout: "", stderr: failure }
            : { status, stdout: stdout + outDecoder.end(), stderr: stderr + errDecoder.end() }));
    }).finally(async () => { controller.abort(); await lease.release(); });
}
function lastLines(s, n = 8) {
    return s.trim().split("\n").slice(-n).join("\n");
}
// A crash's REASON lives at the top of stderr ("Error: <why>"), the
// stack trails beneath it. Keeping only the tail showed frames and
// swallowed the reason — including the engine's "ships with any-doctor"
// explanation (review probe). Keep both ends: the leading lines that
// state the cause, the trailing lines that locate it.
function crashSummary(s) {
    const lines = s.trim().split("\n");
    if (lines.length <= 8)
        return lines.join("\n");
    return [...lines.slice(0, 3), "  …", ...lines.slice(-4)].join("\n");
}
// Loader frames are authored by our own doctor-loader — trusted construction.
// The guards below separate "a usable frame" from "not a frame"; they are not
// schema validation of the doctor contract.
const execLoader = (programPath, mode, timeoutMs = DEFAULT_TIMEOUT_MS) => Effect.gen(function* () {
    const abs = path.resolve(programPath);
    if (!fs.existsSync(abs)) {
        return yield* new ProgramMissing({ programPath: abs });
    }
    const source = yield* Effect.try({
        try: () => readBoundedFile(abs, LIMITS.sourceBytes),
        catch: (e) => new DoctorCrashed({ programPath: abs, detail: String(e) }),
    });
    if (source.includes(SCAFFOLD_TODO)) {
        return yield* new ScaffoldIncomplete({ filePath: abs });
    }
    const gate = scanCapabilities(source);
    if (gate.red.length > 0) {
        return yield* new DoctorUnsafe({
            programPath: abs,
            capabilities: [...new Set(gate.red.map(f => f.capability))],
            findings: gate.red.map(f => `${f.capability}: ${f.detail}`),
        });
    }
    const nodeFlags = yield* Effect.promise(() => permissionArgs(mode.kind === "verify"));
    const out = yield* Effect.tryPromise({
        try: (signal) => spawnLoader(abs, mode, timeoutMs, nodeFlags, signal),
        catch: (e) => new DoctorCrashed({ programPath: abs, detail: String(e) }),
    });
    // Guest console output and every doctor-authored string in the result are
    // untrusted text that callers print. Make them inert here, once, before
    // any renderer, clipboard or prompt can receive a terminal control sequence.
    const stderr = inertText(out.stderr);
    if (out.status !== 0) {
        if (deniedByPermissionModel(stderr)) {
            return yield* new DoctorUnsafe({
                programPath: abs,
                capabilities: [denialCapability(stderr)],
                findings: ["the runtime refused a forbidden capability:", ...lastLines(stderr, 2).split("\n")],
            });
        }
        return yield* new DoctorCrashed({ programPath: abs, detail: crashSummary(stderr || "exit " + out.status) });
    }
    const lines = out.stdout.split("\n");
    // Only the trusted loader writes result frames; guests have no stdout API.
    const idx = lines.findLastIndex(l => l.startsWith(RESULT_SENTINEL));
    const stdout = inertText(out.stdout.slice(0, 500));
    if (idx === -1) {
        return yield* new NoFramedResult({ programPath: abs, stdout });
    }
    let frame;
    try {
        frame = inertData(JSON.parse(lines[idx].slice(RESULT_SENTINEL.length)));
    }
    catch {
        return yield* new NoFramedResult({ programPath: abs, stdout });
    }
    if (frame === null || typeof frame !== "object") {
        return yield* new NoFramedResult({ programPath: abs, stdout });
    }
    return frame;
});
// Frames decode by their declared kind — the contract's Frame union is the
// discriminator; the casts below are keyed to it, not blind.
const asRunResult = (frame) => Effect.gen(function* () {
    var _a;
    if (frame.kind !== "run" || !Array.isArray(frame.findings) || frame.meta === null || typeof frame.meta !== "object") {
        return yield* new NoFramedResult({ programPath: String((_a = frame.root) !== null && _a !== void 0 ? _a : ""), stdout: JSON.stringify(frame).slice(0, 500) });
    }
    const result = frame;
    // The parent IS the host, so capabilities are known here, not asked:
    // whether the identity engine could power this run — the data behind
    // "narrowed" rendering (D20 Stage 2).
    result.capabilities = { analysis: analysisStatus().available };
    return result;
});
const asVerifyResult = (frame) => Effect.gen(function* () {
    var _a;
    if (frame.kind !== "verify" || !Array.isArray(frame.results) || frame.meta === null || typeof frame.meta !== "object") {
        return yield* new NoFramedResult({ programPath: String((_a = frame.programPath) !== null && _a !== void 0 ? _a : ""), stdout: JSON.stringify(frame).slice(0, 500) });
    }
    return frame;
});
// ---- the public interface: plain async, typed failures thrown ----
//
// Effect is an implementation detail of this module. The public functions
// throw the tagged errors above (they extend Error, so callers get _tag
// matching and a stack); concurrency and composition stay inside.
const squash = (cause) => {
    const e = Cause.squash(cause);
    // Defects (interrupt/die) never occur in this module's code paths, but a
    // defect must not escape the typed channel.
    return isRunnerError(e) ? e : new DoctorCrashed({ programPath: "", detail: String(e) });
};
async function drain(effect) {
    const exit = await Effect.runPromiseExit(effect);
    return Exit.match(exit, {
        onFailure: (cause) => { throw squash(cause); },
        onSuccess: (value) => value,
    });
}
const runDoctorE = ({ programPath, targetDir, includeTests }) => Effect.flatMap(execLoader(programPath, { kind: "run", root: path.resolve(targetDir), includeTests }, DEFAULT_TIMEOUT_MS), asRunResult);
const verifyDoctorE = ({ programPath, fixturesPath }) => Effect.gen(function* () {
    const abs = path.resolve(programPath);
    const fixtures = path.resolve(fixturesPath !== null && fixturesPath !== void 0 ? fixturesPath : fixturesPathFor(abs));
    if (!fs.existsSync(fixtures)) {
        return yield* new FixturesMissing({ programPath: abs, fixturesPath: fixtures });
    }
    const source = yield* Effect.try({
        try: () => readBoundedFile(fixtures, LIMITS.sourceBytes),
        catch: (e) => new DoctorCrashed({ programPath: abs, detail: String(e) }),
    });
    if (source.includes(SCAFFOLD_TODO)) {
        return yield* new ScaffoldIncomplete({ filePath: fixtures });
    }
    const frame = yield* execLoader(abs, { kind: "verify", fixtures }, DEFAULT_TIMEOUT_MS);
    return yield* asVerifyResult(frame);
});
export async function runDoctor(options) {
    return drain(runDoctorE(options));
}
// The cohort primitive: every doctor runs as its own confined child
// through a bounded pool — doctors are CPU-bound parsers, and an
// unbounded fan-out contends with the machine's real work. Two doctors
// share one supervised analysis process. Results keep input
// order; a crash is typed data (RunnerError) and never interrupts its
// siblings. Concurrency policy is execution policy — it lives here,
// beside the Doctor-run protocol, and the command layer consumes the
// facade. onProgress fires as each doctor settles (completion order,
// not input order) — the live spinner's fuel; nothing else may depend
// on its timing.
export const DOCTOR_POOL_SIZE = 2;
export async function runDoctorCohort(options, onProgress) {
    const exits = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
        yield* Effect.acquireRelease(Effect.sync(acquireAnalysis), lease => Effect.promise(lease.release));
        return yield* Effect.forEach(options, (o) => Effect.tap(Effect.exit(runDoctorE(o)), (exit) => Effect.sync(() => {
            var _a;
            if (onProgress === undefined)
                return;
            const ok = Exit.isSuccess(exit);
            onProgress({
                total: options.length,
                programPath: o.programPath,
                ok,
                durationMs: ok ? ((_a = exit.value.durationMs) !== null && _a !== void 0 ? _a : 0) : 0,
            });
        })), {
            concurrency: Math.max(1, Math.min(DOCTOR_POOL_SIZE, options.length)),
        });
    })));
    return exits.map((exit, i) => Exit.match(exit, {
        onSuccess: (result) => ({ ok: true, options: options[i], result }),
        onFailure: (cause) => ({ ok: false, options: options[i], cause: squash(cause) }),
    }));
}
export async function verifyDoctor(options) {
    return drain(verifyDoctorE(options));
}
// A doctor whose meta cannot be read is data (a broken doctor), not a
// failure: metaDoctor never throws, it returns { meta: null, error }.
export async function metaDoctor({ programPath }) {
    const frame = await Effect.runPromise(Effect.flatMap(Effect.exit(execLoader(programPath, { kind: "meta" }, META_TIMEOUT_MS)), (exit) => Effect.succeed(Exit.match(exit, {
        onFailure: (cause) => ({ meta: null, cause: squash(cause) }),
        onSuccess: (f) => ({
            meta: f.kind === "meta" && f.meta !== null && typeof f.meta === "object" ? f.meta : null,
        }),
    }))));
    return frame;
}
