import * as fs from "node:fs";
import * as os from "node:os";
import { fileURLToPath } from "node:url";
import { LIMIT_PHRASE } from "./host-limits.js";
const MiB = 1024 * 1024;
// Fixed policy, not doctor-controlled knobs. Byte budgets include JSON encoding.
export const DOCTOR_LIMITS = Object.freeze({
    evaluationMs: 30000,
    stackBytes: 512 * 1024,
    batchItems: 128,
    fileCalls: 50000,
    scanCalls: 1000000,
    // Every source inventory entry plus the scope of calls that name no file.
    workScopes: 100001,
    consoleCalls: 50000,
    scanRequestBytes: 64 * MiB,
    scanResponseBytes: 1024 * MiB,
    wasmBytes: 128 * MiB,
    sourceBytes: 4 * MiB,
    fileBytes: 8 * MiB,
    metadataBytes: MiB,
    fixtureBytes: 8 * MiB,
    fixtureCount: 1000,
    requestBytes: MiB,
    requestTotalBytes: 16 * MiB,
    responseBytes: 32 * MiB,
    responseTotalBytes: 128 * MiB,
    reportBytes: 4 * MiB,
    reportCount: 10000,
    stdoutBytes: 16 * MiB,
    stderrBytes: MiB,
    diagnosticBytes: 8 * 1024,
});
// A doctor budget was exceeded. The message is the wire format read by
// isLimitFailure in host-limits.ts; construct limit failures only through here.
export class DoctorLimit extends Error {
    constructor(resource) { super(`QuickJS ${resource} ${LIMIT_PHRASE}`); }
}
// Shared by the permission probe and QuickJS loader. No credentials, HOME,
// NODE_OPTIONS, NODE_PATH, or startup hooks are inherited. The temp location
// matches the path used by the parent's verify permission flags.
// Children name every file absolutely, so they run from the package's own
// directory. A child started in the caller's working directory keeps that
// directory in use, and on Windows a directory in use cannot be removed or
// renamed until the child has exited.
export const CHILD_CWD = fileURLToPath(new URL(".", import.meta.url));
export function quickjsEnvironment(parent = process.env) {
    const temp = os.tmpdir();
    const env = {
        TMPDIR: temp, TMP: temp, TEMP: temp,
    };
    if (process.platform === "win32" && parent.SystemRoot)
        env.SystemRoot = parent.SystemRoot;
    if (parent.ANY_DOCTOR_QUICKJS_TIMEOUT_MS !== undefined) {
        env.ANY_DOCTOR_QUICKJS_TIMEOUT_MS = parent.ANY_DOCTOR_QUICKJS_TIMEOUT_MS;
    }
    return env;
}
// Read through one descriptor and enforce the bound while reading, including
// files that grow after fstat. Path authorization remains the caller's job.
export function readBoundedFile(file, maxBytes) {
    const fd = fs.openSync(file, "r");
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > maxBytes)
            throw new DoctorLimit("file size");
        const chunks = [];
        let total = 0;
        for (;;) {
            const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - total));
            const count = fs.readSync(fd, chunk, 0, chunk.length, null);
            if (!count)
                return Buffer.concat(chunks, total).toString("utf8");
            total += count;
            if (total > maxBytes)
                throw new DoctorLimit("file size");
            chunks.push(chunk.subarray(0, count));
        }
    }
    finally {
        fs.closeSync(fd);
    }
}
// Work is cumulative, not retained memory. A complete scan can traverse many
// files, but repeated work on one file keeps the original smaller ceilings.
export class DoctorWorkBudget {
    constructor() {
        this.calls = 0;
        this.requests = 0;
        this.responses = 0;
        this.files = new Map();
    }
    charge(file, requests, responses, calls) {
        var _a;
        if (this.failure)
            throw this.failure;
        const scope = (_a = this.files.get(file)) !== null && _a !== void 0 ? _a : { calls: 0, requests: 0, responses: 0 };
        if (!this.files.has(file) && this.files.size >= DOCTOR_LIMITS.workScopes) {
            this.failure = new DoctorLimit("work scope");
            throw this.failure;
        }
        this.files.set(file, scope);
        scope.calls += calls;
        scope.requests += requests;
        scope.responses += responses;
        this.calls += calls;
        this.requests += requests;
        this.responses += responses;
        const resource = scope.calls > DOCTOR_LIMITS.fileCalls || this.calls > DOCTOR_LIMITS.scanCalls ? "SDK call"
            : scope.requests > DOCTOR_LIMITS.requestTotalBytes || this.requests > DOCTOR_LIMITS.scanRequestBytes ? "request"
                : scope.responses > DOCTOR_LIMITS.responseTotalBytes || this.responses > DOCTOR_LIMITS.scanResponseBytes ? "response" : undefined;
        if (resource) {
            this.failure = new DoctorLimit(resource);
            throw this.failure;
        }
    }
}
