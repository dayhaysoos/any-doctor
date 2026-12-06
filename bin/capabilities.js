import { DOCTOR_LIMITS, DoctorLimit, readBoundedFile } from "./doctor-limits.js";
import { maskNonCode } from "./mask.js";
const MODULE_SPEC = /(?:\bfrom\s+|\brequire\s*\(\s*|\bgetBuiltinModule\s*\(\s*)["'](node:)?/;
const RULES = [
    // --- red: no legitimate use in a doctor ---
    { capability: "network", level: "red", on: "raw", kind: "network module import", pattern: new RegExp(MODULE_SPEC.source + String.raw `(https?|http2|net|tls|dns|dgram|undici)["']`) },
    { capability: "network", level: "red", on: "masked", kind: "fetch", pattern: /\bfetch\s*\(/ },
    { capability: "network", level: "red", on: "masked", kind: "http call", pattern: /\bhttps?\s*\.\s*(?:get|request|createServer|Agent)\s*\(/ },
    { capability: "network", level: "red", on: "masked", kind: "WebSocket/XMLHttpRequest/EventSource", pattern: /\bnew\s+(?:WebSocket|XMLHttpRequest|EventSource)\b/ },
    { capability: "network", level: "red", on: "masked", kind: "sendBeacon", pattern: /\bsendBeacon\s*\(/ },
    { capability: "file write", level: "red", on: "masked", kind: "fs write call", pattern: /\bfs\s*\.\s*(?:promises\s*\.\s*)?(?:writeFile|appendFile|createWriteStream|rm|unlink|rename|mkdir|rmdir|truncate|chmod|chown)\w*\s*\(/ },
    { capability: "file write", level: "red", on: "masked", kind: "write call (destructured import)", pattern: /\b(?:writeFile|appendFile|createWriteStream|rmSync|unlinkSync|rm|unlink)\s*\(/ },
    { capability: "subprocess", level: "red", on: "raw", kind: "child_process import", pattern: new RegExp(MODULE_SPEC.source + String.raw `child_process["']`) },
    { capability: "subprocess", level: "red", on: "masked", kind: "process spawn call", pattern: /(?<![.\w])(?:exec|execSync|spawn|spawnSync|execFile|execFileSync|fork)\s*\(/ },
    // A doctor is a single self-contained file: no imports of any kind.
    { capability: "import", level: "red", on: "raw", kind: "import statement (doctors are single-file programs)", pattern: /\b(?:import|export)\b/, followedBy: /\bfrom\s*["'][^"']*["']/ },
    { capability: "import", level: "red", on: "raw", kind: "side-effect import (doctors are single-file programs)", pattern: /^\s*import\s*["'][^"']*["']/ },
    { capability: "import", level: "red", on: "masked", kind: "dynamic import (doctors are single-file programs)", pattern: /\bimport\s*\(/ },
    // `import` is a reserved word: as code it is a declaration unless it is
    // import(...), import.meta or a property name. This is what catches a
    // declaration whose module specifier sits on a later line.
    { capability: "import", level: "red", on: "masked", kind: "import declaration (doctors are single-file programs)", pattern: /(?<![.\w$])import\b(?!\s*[.(:])/ },
    { capability: "import", level: "red", on: "masked", kind: "re-export from a module (doctors are single-file programs)", pattern: /\}\s*from\b/ },
    { capability: "import", level: "red", on: "masked", kind: "require call (doctors are single-file programs)", pattern: /(?<![.\w$])require\s*\(/ },
    { capability: "import", level: "red", on: "masked", kind: "built-in module access through process", pattern: /\bprocess\s*\.\s*(?:getBuiltinModule|binding|_linkedBinding|dlopen)\b/ },
    // --- yellow: legal but out-of-contract, surface it ---
    // (No "fs import" yellow rule exists: every import line is red above —
    // the single-file law — so an fs-import yellow could never fire.)
    { capability: "direct fs read", level: "yellow", on: "masked", kind: "fs read call (bypasses ctx.files)", pattern: /\bfs\s*\.\s*(?:promises\s*\.\s*)?(?:readFile|readdir|stat|existsSync|createReadStream)\w*\s*\(/ },
    { capability: "environment", level: "yellow", on: "masked", kind: "process.env", pattern: /\bprocess\s*\.\s*env\b/ },
    // Code built from a string is invisible to every rule above.
    { capability: "dynamic code", level: "yellow", on: "masked", kind: "eval or Function constructor", pattern: /(?<![.\w$])eval\s*\(|\bnew\s+Function\b/ },
];
// One finding per rule per line; the first matching rule wins a line so the
// report stays a signal, not a wall.
export function scanCapabilities(source) {
    const maskedLines = maskNonCode(source).split("\n");
    const rawLines = source.split("\n");
    const findings = [];
    for (let i = 0; i < rawLines.length; i++) {
        for (const rule of RULES) {
            const line = rule.on === "raw" ? rawLines[i] : maskedLines[i];
            if (line !== undefined && matches(rule, line)) {
                findings.push({
                    capability: rule.capability,
                    level: rule.level,
                    line: i + 1,
                    detail: `${rule.kind} (line ${i + 1})`,
                });
                break;
            }
        }
    }
    return {
        findings,
        red: findings.filter(f => f.level === "red"),
        yellow: findings.filter(f => f.level === "yellow"),
    };
}
function matches(rule, line) {
    const first = rule.pattern.exec(line);
    if (first === null)
        return false;
    return rule.followedBy === undefined || rule.followedBy.test(line.slice(first.index + first[0].length));
}
// One scan per file per process: verify's capability line and the tests read
// the same report instead of re-scanning. The runner scans the source it has
// already read and does not come through here.
const scanCache = new Map();
export function scanDoctorFile(programPath) {
    const cached = scanCache.get(programPath);
    if (cached !== undefined)
        return cached;
    const report = readAndScan(programPath);
    scanCache.set(programPath, report);
    return report;
}
function readAndScan(programPath) {
    let source = "";
    try {
        source = readBoundedFile(programPath, DOCTOR_LIMITS.sourceBytes);
    }
    catch (error) {
        // Refusing the doctor is the runner's job. This report only must not
        // describe a file nobody scanned as clean.
        const unscanned = error instanceof DoctorLimit
            ? `not a regular file within the ${DOCTOR_LIMITS.sourceBytes / (1024 * 1024)} MiB source size limit`
            : "the file could not be read";
        return { findings: [], red: [], yellow: [], unscanned };
    }
    return scanCapabilities(source);
}
export function capabilitySummary(report) {
    if (report.unscanned !== undefined)
        return `not scanned — ${report.unscanned}`;
    if (report.findings.length === 0) {
        return "reads via ctx only — no imports, no network, no writes, no subprocesses";
    }
    const parts = [];
    if (report.red.length > 0) {
        parts.push(`RED: ${[...new Set(report.red.map(f => f.capability))].join(", ")}`);
    }
    if (report.yellow.length > 0) {
        parts.push(`note: ${[...new Set(report.yellow.map(f => f.capability))].join(", ")}`);
    }
    return parts.join(" · ");
}
