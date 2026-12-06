import { boundedJson } from "./host-limits.js";
import { DOCTOR_LIMITS } from "./doctor-limits.js";
import { readAnalysisConfig, fileRole, matchesPath } from "./file-scope.js";
import * as path from "path";
import { decodeSearchOp, includeTestsFor, isTestPath, Mode, NamedRuleQuery, RuleQuery, SEARCH_REQUEST, searchBase, withinBase } from "./contract.js";
import { runEngine, EngineQuery, RawSgMatch } from "./engine.js";
import { handleAnalysisRequest } from "./analysis-host.js";

// The search host: the doctor child cannot spawn (Confinement), so it asks
// any-doctor to run the Engine over a dedicated channel. This module is
// the host side — a pure function from request line to response JSON,
// directly testable without a real doctor child.
//
// The root check is a security decision: a run may search its target, a
// verify may search its fixture sandboxes under the temp dir, and meta may
// not search at all. The test-path filter is D18's law applied to this
// seam: the same isTestPath predicate the sdk walk uses, the same
// includeTestsFor derivation (run → flag, verify → everything).

type Engine = typeof runEngine;

// One request line in, one response body out (the SEARCH_RESULT sentinel
// is framing added by the transport in the runner). Returns null for lines
// that are not requests. The op discriminator selects the engine query
// shape and now decodes through the contract's one home — an unknown op
// is a loud error, never a silent pattern search. Analysis requests route
// to the sibling analysis host.
export function handleSearchLine(line: string, mode: Mode, engine: Engine = runEngine): string | null {
  if (!line.startsWith(SEARCH_REQUEST)) return null;
  let req: { op?: unknown; pattern?: unknown; rule?: unknown; rules?: unknown; kind?: unknown; file?: unknown; language?: unknown; root?: unknown; includeTests?: unknown; sourceDigest?: unknown; expression?: unknown; query?: unknown; requests?: unknown };
  try {
    req = JSON.parse(line.slice(SEARCH_REQUEST.length));
  } catch {
    return JSON.stringify({ error: "ctx.search failed: malformed host request" });
  }
  const base = searchBase(mode);
  // resolve() collapses `..` and anchors relatives — a prefix check on the
  // raw string would let /target/../../etc through.
  const root = typeof req.root === "string" ? path.resolve(req.root) : "";
  if (base === "" || !withinBase(root, base)) {
    return JSON.stringify({ error: "ctx.search failed: search root is outside the allowed target" });
  }
  const decoded = decodeSearchOp(req.op ?? "pattern");
  if ("error" in decoded) return JSON.stringify({ error: decoded.error });
  if (decoded.op === "analysis") {
    return boundedJson(handleAnalysisRequest({ kind: req.kind, file: req.file, root: req.root, sourceDigest: req.sourceDigest, expression: req.expression, query: req.query, requests: req.requests }, mode), DOCTOR_LIMITS.responseBytes - 1024);
  }
  const language = typeof req.language === "string" ? req.language : "TypeScript";
  const query: EngineQuery =
    decoded.op === "rule"
      ? { op: decoded.op, rule: (req.rule ?? {}) as RuleQuery }
      : decoded.op === "rules"
        ? { op: decoded.op, rules: (req.rules ?? []) as NamedRuleQuery[] }
        : { op: decoded.op, pattern: String(req.pattern ?? "") };
  const r = engine(query, language, root);
  if (!r.ok) return JSON.stringify({ error: r.error });
  const config = readAnalysisConfig(root);
  const eligible = r.matches.filter(m => fileRole(matchRel(root,m),config) !== "generated" && !config.exclude.some(p => matchesPath(matchRel(root,m),p)));
  const matches = (mode.kind === "verify" && req.includeTests === false ? false : includeTestsFor(mode)) ? eligible : eligible.filter((m) => !isTestPath(matchRel(root, m)));
  return boundedJson({ matches }, DOCTOR_LIMITS.responseBytes - 1024);
}

// Engine paths arrive root-prefixed or already root-relative; either way
// the predicate answers on the path relative to the search root. A match
// with no file is unclassifiable and stays.
function matchRel(root: string, m: RawSgMatch): string {
  const f = m.file ?? "";
  return f.startsWith(root + path.sep) ? f.slice(root.length + 1) : f;
}
