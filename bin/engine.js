import { DOCTOR_LIMITS } from "./doctor-limits.js";
import { HOST_LIMITS } from "./host-limits.js";
import { spawnSync } from "child_process";
import * as fs from "fs";
import { createRequire } from "module";
import * as path from "path";
import { relativePath } from "./file-scope.js";
import { fileURLToPath } from "url";
// The Engine: the one place that knows how to run ast-grep. The search
// host sits on it — there is exactly one path from ctx.search to here
// (the sdk asks the host; a channel-less ctx.search fails loudly, so no
// unconfined route exists). CONTEXT.md names this seam: ast-grep today; a
// different backend slots in here alone.
//
// The binary ships WITH the package (@ast-grep/cli, its platform binaries
// as npm optionalDependencies — the same distribution pattern as oxc).
// A user installs nothing: npx/npm install pulls the right platform
// binary automatically. Resolution order, one home, tried once and cached:
//   1. the postinstall copy inside @ast-grep/cli,
//   2. the platform package's own binary (present even under
//      --ignore-scripts, where postinstall never ran),
//   3. ast-grep on PATH, then sg (for machines that already have it),
//   4. the loud error — unsupported platforms only.
const require_ = createRequire(import.meta.url);
let cachedBinary;
// A candidate counts only if it is a NATIVE executable, never a script.
// Under --ignore-scripts the postinstall never runs and @ast-grep/cli's
// bin files remain #!/usr/bin/env node shims — spawning one where env
// cannot find node fails confusingly (the review's probe). Native
// binaries begin with magic bytes; every script begins "#!". The
// platform package's binary is always the postinstall-copied original,
// so it is tried FIRST and the shim can never shadow it.
function isNativeExecutable(p) {
    try {
        const fd = fs.openSync(p, "r");
        try {
            const buf = Buffer.alloc(2);
            const n = fs.readSync(fd, buf, 0, 2, 0);
            return n === 2 && !(buf[0] === 0x23 && buf[1] === 0x21);
        }
        finally {
            fs.closeSync(fd);
        }
    }
    catch {
        return false;
    }
}
// The picker, pure over its candidate list (ordered by preference) so
// the shim-shadowing law is pinnable without a real stripped install.
export function pickNativeBinary(candidates) {
    for (const candidate of candidates) {
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            if (isNativeExecutable(candidate))
                return candidate;
        }
        catch {
            // next candidate
        }
    }
    return null;
}
export function resolveAstGrepBinary() {
    var _a;
    if (cachedBinary !== undefined)
        return cachedBinary;
    const candidates = [];
    try {
        const pkgRoot = path.dirname(require_.resolve("@ast-grep/cli/package.json"));
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
        const platformSuffix = `-${process.platform}-${process.arch}`;
        // 1. the platform package's own binary — native by construction,
        //    present even under --ignore-scripts.
        for (const dep of Object.keys((_a = pkg.optionalDependencies) !== null && _a !== void 0 ? _a : {})) {
            if (dep.includes(platformSuffix)) {
                try {
                    const depRoot = path.dirname(require_.resolve(`${dep}/package.json`));
                    candidates.push(path.join(depRoot, "ast-grep"), path.join(depRoot, "ast-grep.exe"));
                }
                catch {
                    // not installed on this machine — next candidate
                }
            }
        }
        // 2. the postinstall copy inside @ast-grep/cli — same bytes after a
        //    normal install; a shim (never native, never picked) before one.
        candidates.push(path.join(pkgRoot, "ast-grep"), path.join(pkgRoot, "ast-grep.exe"));
    }
    catch {
        // @ast-grep/cli absent (unsupported install) — PATH is next
    }
    cachedBinary = pickNativeBinary(candidates);
    return cachedBinary;
}
// One batched query over a real repo emits tens of megabytes of JSON (the
// async pilot's ten patterns produce 24MB over a 979-file repo) —
// spawnSync's 1MB default truncates that mid-array, and the crash reads as
// an ast-grep bug instead of a buffer bug. The ceiling exists so a runaway
// pattern (matching near-every node of a monorepo) fails loudly here
// instead of buffering without end.
const MAX_BUFFER_BYTES = DOCTOR_LIMITS.responseBytes;
const SPAWN_OPTS = { encoding: "utf8", timeout: HOST_LIMITS.operationMs, maxBuffer: MAX_BUFFER_BYTES };
function invoke(args, root) {
    const bundled = resolveAstGrepBinary();
    if (bundled !== null) {
        return spawnSync(bundled, [...args, root], SPAWN_OPTS);
    }
    // No bundled binary (a platform without a prebuilt one, or an install
    // without optional dependencies): an ast-grep installed system-wide. This
    // process runs with a scrubbed environment that carries no PATH, so the
    // name is looked up in the operating system's default program directories
    // only. A directory the scanned repository can write to is never searched.
    // ast-grep's old name `sg` is not tried: every version new enough has the
    // new name, and on Linux `sg` is an unrelated system program.
    return spawnSync("ast-grep", [...args, root], SPAWN_OPTS);
}
function missingEngine(r) {
    return Boolean(r.error && r.error.code === "ENOENT");
}
// spawnSync reports an exceeded maxBuffer as ENOBUFS (verified Node 14–26;
// ERR_CHILD_PROCESS_STDIO_MAXBUFFER is the streams-side name and is kept
// for belt and braces). The distinction matters: without this check the
// truncated stdout falls through to JSON.parse and surfaces as a
// misleading "unparseable output" complaint.
export function isBufferOverflow(r) {
    var _a;
    const code = (_a = r.error) === null || _a === void 0 ? void 0 : _a.code;
    return code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
}
// Every query passes `--config`, and rule queries pass `scan
// --inline-rules`; older ast-greps lack them. A clap complaint about the flag
// or the subcommand is an age problem, not a query problem — say so instead
// of forwarding CLI noise. Only a system-wide ast-grep can be too old: the
// bundled one is the version this module was written against.
function tooOld(stderr) {
    return /--inline-rules|--config|unrecognized subcommand|unexpected argument/.test(stderr);
}
// ast-grep discovers sgconfig.yml from the working directory upward, and that
// file can name a native library to load as a custom language. An explicit
// config disables discovery, so a scanned repository cannot configure the
// engine. The file ships with the package; without it the engine does not run.
const ENGINE_CONFIG = fileURLToPath(new URL("../engine/sgconfig.yml", import.meta.url));
export function runEngine(query, language, root) {
    if (!fs.existsSync(ENGINE_CONFIG)) {
        return { ok: false, error: "ctx.search failed: the engine configuration shipped with any-doctor is missing — reinstall any-doctor" };
    }
    let args;
    if (query.op === "pattern") {
        args = ["run", "--config", ENGINE_CONFIG, "-p", query.pattern, "-l", language, "--json"];
    }
    else if (query.op === "rule") {
        args = ["scan", "--config", ENGINE_CONFIG, "--inline-rules", JSON.stringify({ language, rule: toSgRule(query.rule) }), "--json"];
    }
    else {
        // ast-grep accepts multiple inline rules separated by a `---` line;
        // each match comes back tagged with its rule's id.
        args = [
            "scan",
            "--config", ENGINE_CONFIG,
            "--inline-rules",
            query.rules.map((r) => JSON.stringify({ id: r.id, language, rule: toSgRule(r) })).join("\n---\n"),
            "--json",
        ];
    }
    const r = invoke(args, root);
    if (missingEngine(r)) {
        return {
            ok: false,
            error: "ctx.search needs the ast-grep engine: it ships with any-doctor as the optional package @ast-grep/cli, which has a binary for macOS, Windows and glibc Linux. It is missing from this install, and no ast-grep was found in the system's program directories — reinstall any-doctor with optional dependencies, or on a platform without a prebuilt binary install ast-grep 0.45 or newer system-wide.",
        };
    }
    if (isBufferOverflow(r)) {
        return {
            ok: false,
            error: `ctx.search outgrew the engine's ${MAX_BUFFER_BYTES / (1024 * 1024)}MB output buffer — the query matches too much code for one batch; narrow the patterns or split the batch`,
        };
    }
    if (r.status !== 0 && !String(r.stdout).trim()) {
        if (resolveAstGrepBinary() === null && tooOld(String(r.stderr))) {
            return { ok: false, error: "ctx.search needs ast-grep 0.45 or newer: the system-wide ast-grep used in place of the bundled one does not accept the options any-doctor passes — upgrade it" };
        }
        return { ok: false, error: "ctx.search failed: " + (r.stderr || "ast-grep exited " + r.status) };
    }
    let raw;
    try {
        raw = JSON.parse(String(r.stdout));
    }
    catch {
        raw = undefined;
    }
    if (!Array.isArray(raw)) {
        return {
            ok: false,
            error: `ctx.search produced unparseable output from ast-grep — refusing to report a false green. First bytes: ${JSON.stringify(String(r.stdout).slice(0, 120))}`,
        };
    }
    return { ok: true, matches: toMatches(raw, root) };
}
// The curated subset, translated to ast-grep's rule dialect. stopBy
// defaults to "end" HERE — one home for the divergence from ast-grep's
// own neighbor default, so every consumer gets it without remembering.
function toSgRule(query) {
    var _a;
    const rule = { pattern: query.pattern };
    if (query.inside) {
        rule.inside = { pattern: query.inside.pattern, stopBy: (_a = query.inside.stopBy) !== null && _a !== void 0 ? _a : "end" };
    }
    return rule;
}
// ast-grep names files root-prefixed or already root-relative. Doctors and
// the source inventory name files root-relative with forward slashes; this
// is the one place that conversion happens.
function matchFile(file, root) {
    return path.isAbsolute(file) ? relativePath(root, file) : file.split(path.sep).join("/");
}
// The engine's raw match becomes the doctor's Match: extent and captures
// kept, sigils stripped ($$$ARGS arrives as captures.ARGS — an array for
// multi-metavariables, a single Capture otherwise). Lines are 1-based;
// columns pass through as the engine reports them, as they always have.
function toMatches(raw, root) {
    return raw.map(m => {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j;
        const captures = capturesOf(m);
        return {
            file: matchFile(m.file || "", root),
            line: ((_c = (_b = (_a = m.range) === null || _a === void 0 ? void 0 : _a.start) === null || _b === void 0 ? void 0 : _b.line) !== null && _c !== void 0 ? _c : 0) + 1,
            column: ((_f = (_e = (_d = m.range) === null || _d === void 0 ? void 0 : _d.start) === null || _e === void 0 ? void 0 : _e.column) !== null && _f !== void 0 ? _f : 1),
            text: m.text || "",
            ...(m.ruleId !== undefined ? { ruleId: m.ruleId } : {}),
            ...(((_g = m.range) === null || _g === void 0 ? void 0 : _g.end) !== undefined ? { endLine: ((_h = m.range.end.line) !== null && _h !== void 0 ? _h : 0) + 1, endColumn: (_j = m.range.end.column) !== null && _j !== void 0 ? _j : 0 } : {}),
            ...(captures !== undefined ? { captures } : {}),
        };
    });
}
function capturesOf(m) {
    var _a, _b;
    const single = (_a = m.metaVariables) === null || _a === void 0 ? void 0 : _a.single;
    const multi = (_b = m.metaVariables) === null || _b === void 0 ? void 0 : _b.multi;
    if (single === undefined && multi === undefined)
        return undefined;
    const out = {};
    for (const [key, capture] of Object.entries(single !== null && single !== void 0 ? single : {})) {
        out[key.replace(/^\$+/, "")] = toCapture(capture);
    }
    for (const [key, captures] of Object.entries(multi !== null && multi !== void 0 ? multi : {})) {
        // ast-grep's multi-captures include separator tokens (`","` between
        // arguments) as their own captures — dialect noise the seam absorbs:
        // a multi-capture array is the captured NODES, never the commas.
        out[key.replace(/^\$+/, "")] = (captures !== null && captures !== void 0 ? captures : [])
            .filter((c) => { var _a; return ((_a = c.text) !== null && _a !== void 0 ? _a : "").trim() !== ","; })
            .map(toCapture);
    }
    return out;
}
function toCapture(c) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m, _o;
    return {
        text: (_a = c.text) !== null && _a !== void 0 ? _a : "",
        line: ((_d = (_c = (_b = c.range) === null || _b === void 0 ? void 0 : _b.start) === null || _c === void 0 ? void 0 : _c.line) !== null && _d !== void 0 ? _d : 0) + 1,
        column: (_g = (_f = (_e = c.range) === null || _e === void 0 ? void 0 : _e.start) === null || _f === void 0 ? void 0 : _f.column) !== null && _g !== void 0 ? _g : 0,
        endLine: ((_k = (_j = (_h = c.range) === null || _h === void 0 ? void 0 : _h.end) === null || _j === void 0 ? void 0 : _j.line) !== null && _k !== void 0 ? _k : 0) + 1,
        endColumn: (_o = (_m = (_l = c.range) === null || _l === void 0 ? void 0 : _l.end) === null || _m === void 0 ? void 0 : _m.column) !== null && _o !== void 0 ? _o : 0,
    };
}
