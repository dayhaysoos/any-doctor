import { boundedJson } from "./host-limits.js";
import { DOCTOR_LIMITS } from "./doctor-limits.js";
import { readAnalysisConfig, fileRole, inDiagnosticScope, matchesPath } from "./file-scope.js";
import * as path from "path";
import { decodeSearchOp, includeTestsFor, isSearchLanguage, SEARCH_REQUEST, searchBase, withinBase } from "./contract.js";
import { runEngine } from "./engine.js";
import { handleAnalysisRequest } from "./analysis-host.js";
// One request line in, one response body out (the SEARCH_RESULT sentinel
// is framing added by the transport in the runner). Returns null for lines
// that are not requests. The op discriminator selects the engine query
// shape and now decodes through the contract's one home — an unknown op
// is a loud error, never a silent pattern search. Analysis requests route
// to the sibling analysis host.
export function handleSearchLine(line, mode, engine = runEngine) {
    var _a, _b, _c, _d, _e;
    if (!line.startsWith(SEARCH_REQUEST))
        return null;
    let req;
    try {
        req = JSON.parse(line.slice(SEARCH_REQUEST.length));
    }
    catch {
        return JSON.stringify({ error: "ctx.search failed: malformed host request" });
    }
    const base = searchBase(mode);
    // resolve() collapses `..` and anchors relatives — a prefix check on the
    // raw string would let /target/../../etc through.
    const root = typeof req.root === "string" ? path.resolve(req.root) : "";
    if (base === "" || !withinBase(root, base)) {
        return JSON.stringify({ error: "ctx.search failed: search root is outside the allowed target" });
    }
    const decoded = decodeSearchOp((_a = req.op) !== null && _a !== void 0 ? _a : "pattern");
    if ("error" in decoded)
        return JSON.stringify({ error: decoded.error });
    if (decoded.op === "analysis") {
        return boundedJson(handleAnalysisRequest({ kind: req.kind, file: req.file, root: req.root, sourceDigest: req.sourceDigest, expression: req.expression, query: req.query, requests: req.requests }, mode), DOCTOR_LIMITS.responseBytes - 1024);
    }
    // Search is a read path. Only source grammars are answered; see SEARCH_LANGUAGES.
    const language = (_b = req.language) !== null && _b !== void 0 ? _b : "TypeScript";
    if (!isSearchLanguage(language))
        return JSON.stringify({ error: "ctx.search failed: unsupported search language" });
    const query = decoded.op === "rule"
        ? { op: decoded.op, rule: ((_c = req.rule) !== null && _c !== void 0 ? _c : {}) }
        : decoded.op === "rules"
            ? { op: decoded.op, rules: ((_d = req.rules) !== null && _d !== void 0 ? _d : []) }
            : { op: decoded.op, pattern: String((_e = req.pattern) !== null && _e !== void 0 ? _e : "") };
    const r = engine(query, language, root);
    if (!r.ok)
        return JSON.stringify({ error: r.error });
    // Diagnostic scope: generated and excluded modules never answer, tests only
    // on request. The engine already names files root-relative.
    const config = readAnalysisConfig(root);
    const includeTests = mode.kind === "verify" && req.includeTests === false ? false : includeTestsFor(mode);
    const matches = r.matches.filter(match => inDiagnosticScope(fileRole(match.file, config), includeTests) && !config.exclude.some(pattern => matchesPath(match.file, pattern)));
    return boundedJson({ matches }, DOCTOR_LIMITS.responseBytes - 1024);
}
