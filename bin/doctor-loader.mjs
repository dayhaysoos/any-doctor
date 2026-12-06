import { pathToFileURL } from "url";
import * as fs from "fs";
import { runOnce, certify, ClaimContractViolation } from "./certify.js";
import * as contract from "./contract.js";
import { DOCTOR_LIMITS } from "./doctor-limits.js";
import { loadSandboxedDoctor, loadSandboxedFixtures } from "./doctor-sandbox.js";
// The doctor loader: the child process every doctor program runs inside.
// It owns the Doctor-run choreography — decode the Mode, confine the
// guest runtime, evaluate the doctor, frame the result — and nothing else. Verify
// mode's policies (claim contract, fixture gate, corpora, probes) live in
// the Certification harness; the runner owns the protocol on the parent
// side; this file is the other end.
const USAGE = "usage: doctor-loader.mjs <program.(m)js> <root> [--include-tests] | <program.(m)js> --verify <fixtures.(m)js> | <program.(m)js> --meta";
const SEVERITIES = new Set(["error", "warning", "info"]);
function writeResult(value) {
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json) + Buffer.byteLength(contract.RESULT_SENTINEL) + 2 > DOCTOR_LIMITS.stdoutBytes) {
        throw new Error("doctor output limit exceeded: result frame");
    }
    process.stdout.write("\n" + contract.RESULT_SENTINEL + json + "\n");
}
function validateMeta(mod) {
    const m = mod.meta;
    const problems = [];
    if (!m || typeof m !== "object")
        problems.push("missing meta export");
    if (m && typeof m.id !== "string")
        problems.push("meta.id must be a string");
    if (m && typeof m.description !== "string")
        problems.push("meta.description must be a string");
    if (m && !SEVERITIES.has(String(m.severity)))
        problems.push(`meta.severity must be one of error|warning|info — got ${JSON.stringify(m.severity)}`);
    if (problems.length) {
        console.error("invalid doctor meta: " + problems.join("; "));
        process.exit(3);
    }
}
async function main() {
    // Guest modules always execute in QuickJS. Initialization errors fail closed.
    // The mode arrives as argv and is decoded exactly once, here, into a value.
    const decoded = contract.decodeLoaderArgs(process.argv.slice(2));
    if (decoded === null) {
        console.error(USAGE);
        process.exit(2);
    }
    const prog = decoded.program;
    const mode = decoded.mode;
    const mod = await loadSandboxedDoctor(prog);
    if (typeof mod.doctor !== "function") {
        console.error("doctor program must export `doctor(ctx)` — got: " + Object.keys(mod).join(", "));
        process.exit(3);
    }
    validateMeta(mod);
    const originalLog = console.log;
    console.log = (...args) => { process.stderr.write(args.map(a => String(a)).join(" ") + "\n"); };
    try {
        if (mode.kind === "meta") {
            writeResult({
                protocolVersion: contract.PROTOCOL_VERSION,
                kind: "meta",
                meta: mod.meta,
            });
        }
        else if (mode.kind === "run") {
            const result = await runOnce(mode.root, mod, { includeTests: contract.includeTestsFor(mode) });
            writeResult(result);
        }
        else {
            const fixturesMod = { fixtures: await loadSandboxedFixtures(mode.fixtures) };
            const fixtures = fixturesMod.fixtures;
            if (!Array.isArray(fixtures)) {
                console.error("fixture module must export `fixtures` (array) — got: " + Object.keys(fixturesMod).join(", "));
                process.exit(3);
            }
            if (fixtures.length > DOCTOR_LIMITS.fixtureCount)
                throw new Error("QuickJS fixture count limit exceeded");
            let results;
            try {
                results = await certify(mod, fixtures);
            }
            catch (e) {
                if (e instanceof ClaimContractViolation) {
                    console.error(e.message);
                    process.exit(3);
                }
                throw e;
            }
            writeResult({
                protocolVersion: contract.PROTOCOL_VERSION,
                kind: "verify",
                meta: mod.meta,
                results,
            });
        }
    }
    finally {
        console.log = originalLog;
    }
}
// Direct-invocation guard: importing this module (tests, future tooling)
// never executes a Doctor run — the script body runs only when spawned.
const invokedDirectly = (() => {
    try {
        return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
    }
    catch {
        return false;
    }
})();
try {
    if (invokedDirectly)
        await main();
}
catch (e) {
    const detail = e instanceof Error && e.stack ? e.stack : String(e);
    console.error(Buffer.byteLength(detail) > DOCTOR_LIMITS.stderrBytes ? "doctor output limit exceeded: stderr" : detail);
    process.exit(1);
}
