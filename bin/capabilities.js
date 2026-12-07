import { DOCTOR_LIMITS, DoctorLimit, readBoundedFile } from "./doctor-limits.js";
import { maskNonCode } from "./mask.js";
// Every way code can name a module to load. The name itself follows as a
// string literal. A match must not run on into whitespace: in the code view
// the blanked literal is whitespace too.
const MODULE_KEYWORD = /(?<![.\w$])(?:from|import)\b(?:\s*\()?|(?<![.\w$])require\s*\(|\bgetBuiltinModule\s*\(/g;
const moduleNamed = (names) => new RegExp(String.raw `\s*["'](?:node:)?(?:${names})["']`, "y");
const NETWORK_MODULES = "https?|http2|net|tls|dns|dgram|undici";
const TEXT_MODULE = /(?:\bfrom\s+|\brequire\s*\(\s*|\bgetBuiltinModule\s*\(\s*)["'](node:)?/;
const SPAWN_NAMES = "exec|execSync|spawn|spawnSync|execFile|execFileSync|fork";
const RULES = [
    // --- red: no legitimate use in a doctor ---
    { capability: "network", level: "red", on: "code", kind: "network module import", pattern: MODULE_KEYWORD, specifier: moduleNamed(NETWORK_MODULES) },
    { capability: "network", level: "red", on: "code", kind: "fetch", pattern: /\bfetch\s*\(/ },
    { capability: "network", level: "red", on: "code", kind: "http call", pattern: /\bhttps?\s*\.\s*(?:get|request|createServer|Agent)\s*\(/ },
    { capability: "network", level: "red", on: "code", kind: "WebSocket/XMLHttpRequest/EventSource", pattern: /\bnew\s+(?:WebSocket|XMLHttpRequest|EventSource)\b/ },
    { capability: "network", level: "red", on: "code", kind: "sendBeacon", pattern: /\bsendBeacon\s*\(/ },
    { capability: "file write", level: "red", on: "code", kind: "fs write call", pattern: /\bfs\s*\.\s*(?:promises\s*\.\s*)?(?:writeFile|appendFile|createWriteStream|rm|unlink|rename|mkdir|rmdir|truncate|chmod|chown)\w*\s*\(/ },
    { capability: "file write", level: "red", on: "code", kind: "write call (destructured import)", pattern: /\b(?:writeFile|appendFile|createWriteStream|rmSync|unlinkSync|rm|unlink)\s*\(/ },
    { capability: "subprocess", level: "red", on: "code", kind: "child_process import", pattern: MODULE_KEYWORD, specifier: moduleNamed("child_process") },
    { capability: "subprocess", level: "red", on: "code", kind: "process spawn call", pattern: new RegExp(String.raw `(?<![.\w])(${SPAWN_NAMES})\s*\(`, "g"), exceptLocalFunctions: true },
    // A doctor is a single self-contained file: no imports of any kind.
    // `from` directly followed by a string literal exists only in import and
    // export-from syntax.
    { capability: "import", level: "red", on: "code", kind: "import statement (doctors are single-file programs)", pattern: /(?<![.\w$])from\b/g, specifier: /\s*["']/y },
    { capability: "import", level: "red", on: "code", kind: "side-effect import (doctors are single-file programs)", pattern: /^\s*import\b/g, specifier: /\s*["']/y },
    { capability: "import", level: "red", on: "code", kind: "dynamic import (doctors are single-file programs)", pattern: /\bimport\s*\(/ },
    // `import` is a reserved word: as code it is a declaration unless it is
    // import(...), import.meta or a property name. This is what catches a
    // declaration whose module specifier sits on a later line.
    { capability: "import", level: "red", on: "code", kind: "import declaration (doctors are single-file programs)", pattern: /(?<![.\w$])import\b(?!\s*[.(:])/ },
    { capability: "import", level: "red", on: "code", kind: "re-export from a module (doctors are single-file programs)", pattern: /\}\s*from\b/ },
    { capability: "import", level: "red", on: "code", kind: "require call (doctors are single-file programs)", pattern: /(?<![.\w$])require\s*\(/ },
    { capability: "import", level: "red", on: "code", kind: "built-in module access through process", pattern: /\bprocess\s*\.\s*(?:getBuiltinModule|binding|_linkedBinding|dlopen)\b/ },
    // The same module loads written inside a string, a comment or a template.
    { capability: "network", level: "red", on: "text", kind: "network module import in text the doctor can run as code", pattern: new RegExp(TEXT_MODULE.source + String.raw `(${NETWORK_MODULES})["']`) },
    { capability: "subprocess", level: "red", on: "text", kind: "child_process import in text the doctor can run as code", pattern: new RegExp(TEXT_MODULE.source + String.raw `child_process["']`) },
    { capability: "import", level: "red", on: "text", kind: "import statement in text the doctor can run as code", pattern: /\b(?:import|export)\b/, followedBy: /\bfrom\s*["'][^"']*["']/ },
    { capability: "import", level: "red", on: "text", kind: "side-effect import in text the doctor can run as code", pattern: /^\s*import\s*["'][^"']*["']/ },
    // --- yellow: legal but out-of-contract, surface it ---
    // (No "fs import" yellow rule exists: every import line is red above —
    // the single-file law — so an fs-import yellow could never fire.)
    { capability: "direct fs read", level: "yellow", on: "code", kind: "fs read call (bypasses ctx.files)", pattern: /\bfs\s*\.\s*(?:promises\s*\.\s*)?(?:readFile|readdir|stat|existsSync|createReadStream)\w*\s*\(/ },
    { capability: "environment", level: "yellow", on: "code", kind: "process.env", pattern: /\bprocess\s*\.\s*env\b/ },
    // Code built from a string is invisible to every code rule above.
    { capability: "dynamic code", level: "yellow", on: "code", kind: "eval or Function constructor", pattern: /(?<![.\w$])eval\s*\(|\bnew\s+Function\b/ },
];
// A string becomes a program only through eval or a Function constructor,
// reached by name or through a `constructor` property. A file that mentions
// none of them, anywhere, cannot run its own strings, so a doctor may quote
// an import statement in a message or search for `require("child_process")`
// without being refused. Any mention, even inside a string or as part of a
// longer name, keeps the stricter reading. A name assembled from pieces at
// run time is not visible here; QuickJS is what stops that.
const RUNS_STRINGS = /\beval\b|Function\b|constructor/;
// Function declarations and function-valued bindings under a name the spawn
// rule looks for. Destructuring is deliberately absent: `const { exec } = x`
// takes the name from somewhere else.
const LOCAL_FUNCTION = new RegExp(String.raw `\bfunction\b\s*\*?\s*(${SPAWN_NAMES})\s*\(|\b(?:const|let|var)\s+(${SPAWN_NAMES})\s*=\s*(?:async\b\s*)?(?:function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)`, "g");
// One finding per rule per line; the first matching rule wins a line so the
// report stays a signal, not a wall.
export function scanCapabilities(source) {
    var _a, _b, _c;
    const code = maskNonCode(source, { templateExpressions: true });
    const codeLines = code.split("\n");
    const textLines = source.split("\n");
    const stringsMayRun = RUNS_STRINGS.test(source);
    const localFunctions = new Set();
    for (const declared of code.matchAll(LOCAL_FUNCTION)) {
        const name = (_a = declared[1]) !== null && _a !== void 0 ? _a : declared[2];
        if (name !== undefined)
            localFunctions.add(name);
    }
    const findings = [];
    for (let i = 0; i < textLines.length; i++) {
        const codeLine = (_b = codeLines[i]) !== null && _b !== void 0 ? _b : "", textLine = (_c = textLines[i]) !== null && _c !== void 0 ? _c : "";
        for (const rule of RULES) {
            const matched = rule.on === "code"
                ? matchesCode(rule, codeLine, textLine, localFunctions)
                : stringsMayRun && matchesText(rule, textLine);
            if (matched) {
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
function matchesCode(rule, codeLine, textLine, localFunctions) {
    var _a;
    if (rule.specifier === undefined && !rule.exceptLocalFunctions)
        return rule.pattern.test(codeLine);
    // Each keyword match costs a bounded look at what follows it, so the line
    // is still walked once.
    rule.pattern.lastIndex = 0;
    for (let found = rule.pattern.exec(codeLine); found !== null; found = rule.pattern.exec(codeLine)) {
        if (rule.exceptLocalFunctions) {
            if (!localFunctions.has((_a = found[1]) !== null && _a !== void 0 ? _a : ""))
                return true;
        }
        else if (rule.specifier !== undefined) {
            rule.specifier.lastIndex = found.index + found[0].length;
            if (rule.specifier.test(textLine))
                return true;
        }
        if (found[0].length === 0)
            rule.pattern.lastIndex += 1;
    }
    return false;
}
function matchesText(rule, line) {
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
