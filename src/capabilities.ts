import { DOCTOR_LIMITS, DoctorLimit, readBoundedFile } from "./doctor-limits.js";
import { maskNonCode } from "./mask.js";

// The capability gate: a static scan of a doctor program's source before it
// is ever executed. A doctor's entire legitimate world is the repo on disk
// via ctx — it reads through ctx, searches through ctx, reports through ctx.
// Anything beyond that is out of contract:
//
//   network, file writes, subprocesses  → red. There is no legitimate use.
//   direct fs reads (bypassing ctx), process.env → yellow. Worth surfacing.
//
// Honest label: this scan is a tripwire for slop and obvious malice — it
// sees the doctor file only, so obfuscated programs (eval'd strings,
// computed imports) can evade it. It is not the hostile-code boundary: every
// doctor executes in QuickJS with no Node, network or environment API (see
// docs/quickjs-prototype.md). The scan remains the fast, named first line.
//
// The scan runs in the CLI process, before the sandbox and outside every
// doctor time budget, on text the doctor's author controls. Its cost must
// therefore stay linear in the source size: the source is read under the
// runner's size limit, and no rule may rescan the rest of a line from more
// than one starting point.

export type CapabilityLevel = "red" | "yellow";

export interface CapabilityFinding {
  capability: string;
  level: CapabilityLevel;
  line: number;
  detail: string;
}

export interface CapabilityReport {
  findings: CapabilityFinding[];
  red: CapabilityFinding[];
  yellow: CapabilityFinding[];
  /** Why the source was not scanned. Absent when it was; no findings then means clean. */
  unscanned?: string;
}

interface Rule {
  capability: string;
  level: CapabilityLevel;
  kind: string;
  // "raw" rules see the original source (import/require specifiers live in
  // string literals, which masking would blank); "masked" rules see a
  // comments-and-strings-blanked copy so prose and message text cannot
  // trigger call-site rules.
  on: "raw" | "masked";
  pattern: RegExp;
  // When set, the rule matches only if this also matches after the leftmost
  // `pattern` match, which must end on a word boundary. Two passes over the
  // line; one `a[^\n]*b` expression restarts at every `a` and is quadratic.
  followedBy?: RegExp;
}

const MODULE_SPEC = /(?:\bfrom\s+|\brequire\s*\(\s*|\bgetBuiltinModule\s*\(\s*)["'](node:)?/;

const RULES: Rule[] = [
  // --- red: no legitimate use in a doctor ---
  { capability: "network", level: "red", on: "raw", kind: "network module import", pattern: new RegExp(MODULE_SPEC.source + String.raw`(https?|http2|net|tls|dns|dgram|undici)["']`) },
  { capability: "network", level: "red", on: "masked", kind: "fetch", pattern: /\bfetch\s*\(/ },
  { capability: "network", level: "red", on: "masked", kind: "http call", pattern: /\bhttps?\s*\.\s*(?:get|request|createServer|Agent)\s*\(/ },
  { capability: "network", level: "red", on: "masked", kind: "WebSocket/XMLHttpRequest/EventSource", pattern: /\bnew\s+(?:WebSocket|XMLHttpRequest|EventSource)\b/ },
  { capability: "network", level: "red", on: "masked", kind: "sendBeacon", pattern: /\bsendBeacon\s*\(/ },
  { capability: "file write", level: "red", on: "masked", kind: "fs write call", pattern: /\bfs\s*\.\s*(?:promises\s*\.\s*)?(?:writeFile|appendFile|createWriteStream|rm|unlink|rename|mkdir|rmdir|truncate|chmod|chown)\w*\s*\(/ },
  { capability: "file write", level: "red", on: "masked", kind: "write call (destructured import)", pattern: /\b(?:writeFile|appendFile|createWriteStream|rmSync|unlinkSync|rm|unlink)\s*\(/ },
  { capability: "subprocess", level: "red", on: "raw", kind: "child_process import", pattern: new RegExp(MODULE_SPEC.source + String.raw`child_process["']`) },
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
export function scanCapabilities(source: string): CapabilityReport {
  const maskedLines = maskNonCode(source).split("\n");
  const rawLines = source.split("\n");
  const findings: CapabilityFinding[] = [];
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

function matches(rule: Rule, line: string): boolean {
  const first = rule.pattern.exec(line);
  if (first === null) return false;
  return rule.followedBy === undefined || rule.followedBy.test(line.slice(first.index + first[0].length));
}

// One scan per file per process: verify's capability line and the tests read
// the same report instead of re-scanning. The runner scans the source it has
// already read and does not come through here.
const scanCache = new Map<string, CapabilityReport>();

export function scanDoctorFile(programPath: string): CapabilityReport {
  const cached = scanCache.get(programPath);
  if (cached !== undefined) return cached;
  const report = readAndScan(programPath);
  scanCache.set(programPath, report);
  return report;
}

function readAndScan(programPath: string): CapabilityReport {
  let source = "";
  try {
    source = readBoundedFile(programPath, DOCTOR_LIMITS.sourceBytes);
  } catch (error) {
    // Refusing the doctor is the runner's job. This report only must not
    // describe a file nobody scanned as clean.
    const unscanned = error instanceof DoctorLimit
      ? `not a regular file within the ${DOCTOR_LIMITS.sourceBytes / (1024 * 1024)} MiB source size limit`
      : "the file could not be read";
    return { findings: [], red: [], yellow: [], unscanned };
  }
  return scanCapabilities(source);
}

export function capabilitySummary(report: CapabilityReport): string {
  if (report.unscanned !== undefined) return `not scanned — ${report.unscanned}`;
  if (report.findings.length === 0) {
    return "reads via ctx only — no imports, no network, no writes, no subprocesses";
  }
  const parts: string[] = [];
  if (report.red.length > 0) {
    parts.push(`RED: ${[...new Set(report.red.map(f => f.capability))].join(", ")}`);
  }
  if (report.yellow.length > 0) {
    parts.push(`note: ${[...new Set(report.yellow.map(f => f.capability))].join(", ")}`);
  }
  return parts.join(" · ");
}
