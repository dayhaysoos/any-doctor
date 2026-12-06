import * as os from "os";
import * as path from "path";
// The one severity ordering — worst first. Display rollups (report),
// derivation sorts (summary), and view-model triage (doctor tree) all
// rank through this; score weights and the gate's fail-on bar are
// different questions and keep their own tables.
export const SEVERITY_ORDER = ["error", "warning", "info"];
export function severityRank(s) {
    return SEVERITY_ORDER.indexOf(s);
}
// The default walk's extensions — the empty-scan warning names them in
// prose; composing from the array is what keeps the copy honest the day
// this list changes.
export const DEFAULT_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs"];
// The languages ctx.search may name. Structural search is a read path: any
// other grammar would let a doctor read configuration, shell and data files
// that the source inventory never authorized.
export const SEARCH_LANGUAGES = ["TypeScript", "JavaScript"];
export function isSearchLanguage(value) {
    return typeof value === "string" && SEARCH_LANGUAGES.includes(value);
}
// Doctor-authored text is untrusted data that ends up on a terminal, in a
// clipboard and in agent prompts. Remove C0/C1 controls (keeping line feed and
// tab), line/paragraph separators and bidirectional overrides, so it cannot
// issue terminal commands or reorder what a reviewer reads.
const TEXT_CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
export function inertText(text) {
    return text.replace(TEXT_CONTROLS, "");
}
// The same rule for decoded JSON: every string value and object key.
export function inertData(value) {
    if (typeof value === "string")
        return inertText(value);
    if (Array.isArray(value))
        return value.map(inertData);
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [inertText(key), inertData(item)]));
    }
    return value;
}
// Doctor-authored data is decoded here, once, where its types are defined.
// A doctor's meta and findings arrive as copied JSON of unknown shape; later
// modules (score, gate, report, identity) receive the declared types or the
// doctor fails with a message naming every wrong field. Fields this contract
// does not define are left alone: they are inert data.
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isSeverity = (value) => typeof value === "string" && SEVERITY_ORDER.includes(value);
const isText = (value) => typeof value === "string";
const isTextList = (value) => Array.isArray(value) && value.every(isText);
const isCount = (value, least) => Number.isInteger(value) && Number(value) >= least;
const severityHint = (value) => `must be one of error|warning|info — got ${JSON.stringify(value)}`;
function checkProblems(check, at) {
    if (!isRecord(check))
        return [`${at} must be an object`];
    const problems = [];
    const optional = (key, valid, expected) => {
        if (check[key] !== undefined && !valid(check[key]))
            problems.push(`${at}.${key} must be ${expected}`);
    };
    if (typeof check.id !== "string" || check.id === "")
        problems.push(`${at}.id must be a non-empty string`);
    if (check.severity !== undefined && !isSeverity(check.severity))
        problems.push(`${at}.severity ${severityHint(check.severity)}`);
    for (const key of ["description", "impact", "why", "fix", "claim"])
        optional(key, isText, "a string");
    for (const key of ["needs", "lookalikes"])
        optional(key, isTextList, "an array of strings");
    optional("onUnknown", value => value === "narrow" || value === "skip", `"narrow" or "skip"`);
    optional("reportingUnit", value => value === "occurrence" || value === "file" || value === "project", `"occurrence", "file" or "project"`);
    optional("revision", value => typeof value === "number" && Number.isFinite(value), "a number");
    optional("recipe", isRecord, "an object");
    return problems;
}
/** Every reason `value` is not a DoctorMeta; empty when it is one. */
export function metaProblems(value) {
    if (!isRecord(value))
        return ["missing meta export"];
    const problems = [];
    if (typeof value.id !== "string")
        problems.push("meta.id must be a string");
    if (typeof value.description !== "string")
        problems.push("meta.description must be a string");
    if (!isSeverity(value.severity))
        problems.push(`meta.severity ${severityHint(value.severity)}`);
    if (value.category !== undefined && !isText(value.category))
        problems.push("meta.category must be a string");
    if (value.blindSpots !== undefined && !isTextList(value.blindSpots))
        problems.push("meta.blindSpots must be an array of strings");
    if (value.checks !== undefined) {
        if (!Array.isArray(value.checks))
            problems.push("meta.checks must be an array");
        else
            value.checks.forEach((check, index) => problems.push(...checkProblems(check, `meta.checks[${index}]`)));
    }
    return problems;
}
/** Every reason `value` is not a Finding; empty when it is one. */
export function findingProblems(value) {
    if (!isRecord(value))
        return ["finding must be an object"];
    const problems = [];
    if (typeof value.file !== "string" || value.file === "")
        problems.push("file must be a non-empty string");
    if (!isCount(value.line, 1))
        problems.push("line must be a 1-based integer");
    if (value.column !== undefined && !isCount(value.column, 0))
        problems.push("column must be a 0-based integer");
    if (value.rule !== undefined && !isText(value.rule))
        problems.push("rule must be a string");
    if (value.message !== undefined && !isText(value.message))
        problems.push("message must be a string");
    if (value.severity !== undefined && !isSeverity(value.severity))
        problems.push(`severity ${severityHint(value.severity)}`);
    if (value.evidence !== undefined) {
        const evidence = value.evidence;
        if (!isRecord(evidence))
            problems.push("evidence must be an object");
        else {
            if (!isCount(evidence.endLine, 1))
                problems.push("evidence.endLine must be a 1-based integer");
            if (evidence.endColumn !== undefined && !isCount(evidence.endColumn, 0))
                problems.push("evidence.endColumn must be a 0-based integer");
        }
    }
    return problems;
}
// Scaffolds deliberately contain this marker until an author replaces every
// placeholder. The Runner refuses marked programs and fixtures, so an empty
// starting point can never be mistaken for a completed doctor.
export const SCAFFOLD_TODO = "__ANY_DOCTOR_TODO__";
// All doctors scan the same target, so the cohort's file count is any
// doctor's count; the max is the honest pick when one crashed early. The
// policy lives here, beside the RunOutcome field it fills and the Score
// that divides by it.
export function cohortFileCount(counts) {
    return counts.reduce((m, n) => Math.max(m, n), 0);
}
/** Doctor SDK semantic results are versioned, JSON-safe answers tied to the
 * exact source snapshot analyzed. Unknown is never absence. */
export const SEMANTIC_RESULT_VERSION = 1;
export const ANALYSIS_CAPABILITY_NAMES = ["bindings", "spans", "calls", "identity", "value-path", "value-disposition", "resource-lifetime", "option-presence", "consumers", "structures"];
export const UNKNOWN_REASONS = ["analysis-unavailable", "provider-failure", "unsupported-expression", "outside-owner", "unresolved-identity", "source-changed"];
export const PROTOCOL_VERSION = 1;
export const RESULT_SENTINEL = "###ANY_DOCTOR_V1###";
// ctx.search host protocol: doctor children cannot spawn (permission
// model), so they ask the host to run ast-grep — request out fd 3, result
// back on stdin.
export const SEARCH_REQUEST = "###ANY_DOCTOR_SEARCH###";
export const SEARCH_RESULT = "###ANY_DOCTOR_SEARCH_RESULT###";
export function decodeSearchOp(op) {
    if (op === "pattern" || op === "rule" || op === "rules" || op === "analysis")
        return { op };
    return {
        error: `unknown search-channel op ${JSON.stringify(op)} — known ops: ${["pattern", "rule", "rules", "analysis"].join(", ")}`,
    };
}
export function modeArgs(mode, programPath) {
    switch (mode.kind) {
        case "run": return mode.includeTests === true
            ? [programPath, mode.root, "--include-tests"]
            : [programPath, mode.root];
        case "verify": return [programPath, "--verify", mode.fixtures];
        case "meta": return [programPath, "--meta"];
    }
}
export function decodeLoaderArgs(argv) {
    const [program, second, third] = argv;
    if (!program || program.startsWith("-"))
        return null;
    if (second === "--verify" && third !== undefined)
        return { program, mode: { kind: "verify", fixtures: third } };
    if (second === "--meta" && third === undefined)
        return { program, mode: { kind: "meta" } };
    if (second !== undefined && !second.startsWith("-") && (third === undefined || third === "--include-tests")) {
        return { program, mode: { kind: "run", root: second, ...(third === "--include-tests" ? { includeTests: true } : {}) } };
    }
    return null;
}
// Filename conventions of the doctor contract — the one home for what is a
// doctor file, what is a fixture file, and where a doctor's fixtures live.
export const DOCTOR_FILE_RE = /\.(m|c)?js$/;
export const FIXTURES_FILE_RE = /\.fixtures\.(m|c)?js$/;
// A check id is a short kebab-case noun phrase naming the defect, unique within its doctor,
// over the charset [a-z0-9-] (never "/" — checkKey joins ids with it).
// Prefer naming the defect ("uncleared-settimeout-in-effect") over the
// pattern it searches for.
export function fixturesPathFor(programPath) {
    return programPath.replace(DOCTOR_FILE_RE, "") + ".fixtures.mjs";
}
// One law, in the conventions' home: test files and test directories
// are not production reads. Every read capability applies this predicate —
// the sdk walk prunes by it, the search host filters matches by it. Test
// FILES are test-named code files (.test./.spec. with a code extension);
// test DIRECTORIES are test/tests/__tests__ anywhere in the path.
const TEST_FILE_RE = /(?:\.test|\.spec)\.[cm]?[jt]sx?$/i;
const TEST_DIR_NAMES = new Set(["test", "tests", "__tests__"]);
export function isTestPath(relativePath) {
    if (TEST_FILE_RE.test(relativePath))
        return true;
    return relativePath.split(/[\\/]+/).some((seg) => TEST_DIR_NAMES.has(seg));
}
// The read-containment laws, one home each. withinDir is the strict
// form — the path IS the directory or lies beneath it — and is what a
// repo root, a sandbox dir, an evidence read, or a per-file check
// enforces. withinBase guards BASES, which the channel hosts derive per
// mode: a run's target directory, or verify's mkdtemp sandbox PREFIX
// (any any-doctor-verify-* dir qualifies — hence the anchored form for
// dash-suffixed bases). Private copies are how the `..`-resolution
// subtlety gets forgotten (resolve() collapses it; a raw prefix check
// would let /target/../../etc through). Fusing the two forms would WIDEN
// strict roots whose path happens to end in "-" — found in review; kept
// apart on purpose.
export function withinDir(p, dir) {
    return p === dir || p.startsWith(dir + path.sep);
}
export function withinBase(root, base) {
    // Callers resolve `root`; resolve the base the same way, or a base written
    // with forward slashes never contains anything on Windows.
    const resolved = path.resolve(base);
    return base.endsWith("-") ? root.startsWith(resolved) : withinDir(root, resolved);
}
// The base a mode's reads must stay within: a run's target directory, a
// verify's sandbox prefix under the temp dir, or nothing for meta (meta
// may not read at all). Pure function of the Mode — placed with it.
export function searchBase(mode) {
    switch (mode.kind) {
        case "verify": return path.join(os.tmpdir(), "any-doctor-verify-");
        case "run": return mode.root;
        case "meta": return "";
    }
}
// One derivation, one home: a run scans test files only when --include-tests
// asks; a verify always sees everything its fixtures seed (D18) — the
// sandbox is the doctor's own world.
export function includeTestsFor(mode) {
    if (mode.kind === "verify")
        return true;
    return mode.kind === "run" && mode.includeTests === true;
}
// The re-run command embedded in copied prompts. invoker defaults to
// the installed binary name; callers running via node or npx pass their own.
export function runCommandFor(doctorPath, root, invoker = "any-doctor") {
    return `${invoker} run "${doctorPath}" "${root}"`;
}
// The fixture gate, D20: rule-aware and multiset. The key is
// rule:file:line — a wrong-rule finding at the right line is both a
// missing expectation and an unexpected finding (the gate was rule-blind
// for multi-check doctors), and two findings where one was expected leave
// one unexpected (duplicates used to collapse into one satisfied entry).
// A finding or expectation without a rule keys on "" — rule-less expected
// matches rule-less findings only.
export function compareFindings(expected, actual) {
    var _a, _b, _c;
    const key = (f) => { var _a; return JSON.stringify([(_a = f.rule) !== null && _a !== void 0 ? _a : "", f.file, f.line]); };
    const entry = (f) => ({
        ...(f.rule === undefined ? {} : { rule: f.rule }), file: f.file, line: f.line,
        ...(f.column === undefined ? {} : { column: f.column }),
    });
    const budget = new Map();
    for (const e of expected) {
        const rows = (_a = budget.get(key(e))) !== null && _a !== void 0 ? _a : [];
        rows.push({ expected: e, used: false });
        budget.set(key(e), rows);
    }
    const unexpected = [];
    for (const a of actual) {
        const rows = (_b = budget.get(key(a))) !== null && _b !== void 0 ? _b : [];
        // Consume exact columns before legacy wildcard expectations.
        const match = (_c = rows.find(r => !r.used && r.expected.column !== undefined && r.expected.column === a.column)) !== null && _c !== void 0 ? _c : rows.find(r => !r.used && r.expected.column === undefined);
        if (match)
            match.used = true;
        else
            unexpected.push(entry(a));
    }
    const missing = [...budget.values()].flatMap(rows => rows.filter(r => !r.used).map(r => entry(r.expected)));
    return { missing, unexpected };
}
// Preserve the public contract exports while the locally complete recipe
// registry owns the implementation and implied-capability metadata.
export { checkAnalysisNeeds, narrowedCheckIds, recipeAnalysisNeeds } from "./recipe-definitions.js";
// The within-run occurrence handle: checkKey plus coordinates, COLUMN
// INCLUDED — two findings on one line are two occurrences, and one
// decision must never hide both (the review-probe bug: this key dropped
// columns, so display filters suppressed by line). One home — the
// identity layer keys evidence by it, decisions address findings by it,
// and every surface composes it from these parts.
export function readKeyFor(checkKey, file, line, column) {
    return `${checkKey}@${file}:${line}${column !== undefined ? `:${column}` : ""}`;
}
export function resolveFinding(meta, finding) {
    var _a, _b, _c, _d, _e, _f, _g;
    const checkId = (_a = finding.rule) !== null && _a !== void 0 ? _a : meta.id;
    const check = (_b = meta.checks) === null || _b === void 0 ? void 0 : _b.find(c => c.id === checkId);
    return {
        doctorId: meta.id,
        checkId,
        checkKey: meta.id + "/" + checkId,
        description: (_c = check === null || check === void 0 ? void 0 : check.description) !== null && _c !== void 0 ? _c : meta.description,
        severity: (_e = (_d = finding.severity) !== null && _d !== void 0 ? _d : check === null || check === void 0 ? void 0 : check.severity) !== null && _e !== void 0 ? _e : meta.severity,
        declaredSeverity: (_f = check === null || check === void 0 ? void 0 : check.severity) !== null && _f !== void 0 ? _f : meta.severity,
        category: (_g = meta.category) !== null && _g !== void 0 ? _g : "general",
        impact: check === null || check === void 0 ? void 0 : check.impact,
        why: check === null || check === void 0 ? void 0 : check.why,
        fix: check === null || check === void 0 ? void 0 : check.fix,
        blindSpots: meta.blindSpots,
        finding,
    };
}
