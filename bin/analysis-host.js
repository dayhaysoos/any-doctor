import { BoundedCache, HOST_LIMITS, HostResourceLimit, isLimitFailure, measureData } from "./host-limits.js";
import { DOCTOR_LIMITS, readBoundedFile } from "./doctor-limits.js";
import { createHash } from "node:crypto";
import { projectConsumers } from "./project-consumers.js";
import { functionStructures } from "./function-structure.js";
import * as fs from "fs";
import * as path from "path";
import { relativePath } from "./file-scope.js";
import { searchBase, SEMANTIC_RESULT_VERSION, withinBase, withinDir } from "./contract.js";
import { analysisStatus, analyzeBindings, analyzeSpans, analyzeCalls, semanticProviderProvenance } from "./analysis.js";
import { callIdentityResult, identityResult, optionPresenceResult, recipeEvaluationRuntime, resourceLifetimeResult, valueAtPathResult, valueDispositionResult } from "./doctor-sdk.js";
import { RECIPE_DEFINITIONS } from "./recipe-definitions.js";
import { parseIdentityQuery, parseOptionQuery } from "./semantic-query-parsers.js";
// One bounded cache per supervised host process, so
// the lifetime is the any-doctor invocation; across a cohort's doctors
// the same unchanged file answers from memory.
const modelCache = new BoundedCache(HOST_LIMITS.modelCacheBytes / 3);
const callsCache = new BoundedCache(HOST_LIMITS.modelCacheBytes / 3);
const spansCache = new BoundedCache(HOST_LIMITS.modelCacheBytes / 3);
// Test seam: the model cache is keyed by content digest for the process
// lifetime; tests bust it between cases. Invisible to slop's
// default run. Consumer graphs include test evidence independently.
export function clearAnalysisCache() {
    modelCache.clear();
    spansCache.clear();
    callsCache.clear();
}
// Pair parsing with evaluation so each semantic kind has one typed owner.
function semanticHandler(parse, evaluate) {
    return (value) => {
        const query = parse(value);
        return query === null ? null : (file, source, facts, expression) => evaluate(file, source, facts, expression, query);
    };
}
const recipeSemanticHandlers = {};
for (const candidate of Object.values(RECIPE_DEFINITIONS)) {
    const definition = candidate;
    recipeSemanticHandlers[definition.kind] = semanticHandler(definition.parse, (file, source, facts, expression, query) => definition.evaluate(recipeEvaluationRuntime, file, source, facts, expression, query));
}
const semanticHandlers = {
    "call-identity": semanticHandler(parseIdentityQuery, callIdentityResult),
    identity: semanticHandler(parseIdentityQuery, identityResult),
    "value-path": semanticHandler(parseValuePathQuery, valueAtPathResult),
    "value-disposition": semanticHandler(parseDispositionQuery, valueDispositionResult),
    "resource-lifetime": semanticHandler(parseResourceQuery, resourceLifetimeResult),
    "option-presence": semanticHandler(parseOptionQuery, optionPresenceResult),
    ...recipeSemanticHandlers,
};
export function handleAnalysisRequest(req, mode, analyzer = analyzeBindings, status = analysisStatus, spansAnalyzer = analyzeSpans, callsAnalyzer = analyzeCalls) {
    const base = searchBase(mode);
    const root = typeof req.root === "string" ? path.resolve(req.root) : "";
    if (base === "" || !withinBase(root, base)) {
        return { error: "ctx.analysis failed: analysis root is outside the allowed target" };
    }
    if (req.kind === "available") {
        const s = status();
        const provider = status === analysisStatus ? semanticProviderProvenance() : undefined;
        return s.available
            ? { available: true, ...(provider ? { provider } : {}) }
            : { available: false, reason: s.reason, ...(provider ? { provider } : {}) };
    }
    if (req.kind === "semantic-batch") {
        if (!Array.isArray(req.requests) || req.requests.length > DOCTOR_LIMITS.batchItems)
            throw new HostResourceLimit("batch items");
        if (typeof req.file !== "string" || !req.file)
            return { error: "batch needs a file" };
        // Validate the complete operation list before reading or computing a model.
        const operations = req.requests.map(item => {
            if (!item || typeof item !== "object" || typeof item.kind !== "string" || !Object.hasOwn(semanticHandlers, item.kind))
                throw new Error("invalid semantic batch operation");
            const expression = parseExpression(item.expression);
            const evaluate = semanticHandlers[item.kind](item.query);
            return { expression, evaluate };
        });
        if (!status().available)
            return { batch: operations.map(() => ({ semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "analysis-unavailable" } })) };
        if (typeof req.sourceDigest !== "string")
            return { error: "batch requires source digest" };
        const abs = path.resolve(root, req.file);
        if (!withinDir(abs, root))
            return { error: "analysis file outside root" };
        const model = cachedModel(abs, root, callsCache, callsAnalyzer, req.file, req.sourceDigest);
        const batch = [];
        let bytes = 0;
        for (const operation of operations) {
            const result = evaluateSemantic(req.file, operation.expression, operation.evaluate, model);
            bytes += measureData(result, DOCTOR_LIMITS.responseBytes - bytes, false);
            batch.push(result);
        }
        // Preserve per-question reuse statistics: only the first question can
        // acquire a model; later questions reuse that same captured model.
        for (let i = 1; i < batch.length; i++) {
            if (batch[i].execution)
                batch[i].execution = { modelRequests: 0, modelCacheHits: "error" in model ? 0 : 1 };
        }
        return { batch };
    }
    const semantic = typeof req.kind === "string" && Object.hasOwn(semanticHandlers, req.kind)
        ? semanticHandlers[req.kind] : undefined;
    if (semantic && !status().available) {
        return {
            semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "analysis-unavailable" },
            execution: { modelRequests: 0, modelCacheHits: 0 },
        };
    }
    if (semantic && typeof req.sourceDigest !== "string") {
        return {
            semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "source-changed" },
            execution: { modelRequests: 0, modelCacheHits: 0 },
        };
    }
    if ((req.kind === "structures") && typeof req.file === "string" && req.sourceDigest !== undefined) {
        try {
            const abs = path.resolve(root, req.file);
            if (!withinDir(abs, root) || !withinDir(fs.realpathSync(abs), fs.realpathSync(root)))
                return { error: "analysis file outside root" };
            const digest = createHash("sha256").update(readBoundedFile(abs, DOCTOR_LIMITS.fileBytes)).digest("hex");
            if (digest !== req.sourceDigest)
                return { error: `source changed during analysis: ${req.file}` };
        }
        catch (e) {
            return { error: String(e) };
        }
    }
    if (req.kind === "project" || req.kind === "structures") {
        try {
            if (!status().available)
                return { error: "consumer/structure analysis unavailable" };
            if (req.kind === "project")
                return { project: projectConsumers(root) };
            if (typeof req.file !== "string" || !req.file)
                return { error: "structures needs a file" };
            const abs = path.resolve(root, req.file);
            if (!withinDir(abs, root) || !withinDir(fs.realpathSync(abs), fs.realpathSync(root)))
                return { error: "structure file is outside root" };
            return { structures: functionStructures(req.file, readBoundedFile(abs, DOCTOR_LIMITS.fileBytes)) };
        }
        catch (e) {
            return { error: String(e) };
        }
    }
    if (req.kind === "bindings" || req.kind === "spans" || req.kind === "calls" || semantic) {
        if (typeof req.file !== "string" || req.file === "") {
            return { error: `ctx.analysis.${req.kind} needs a "file" path` };
        }
        const abs = path.resolve(root, req.file);
        if (!withinDir(abs, root)) {
            return { error: `ctx.analysis failed: file is outside the search root: ${req.file}` };
        }
        if (semantic) {
            const expression = parseExpression(req.expression);
            const evaluate = semantic(req.query);
            if (!expression || !evaluate)
                return { semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "unsupported-expression" } };
            const model = cachedModel(abs, root, callsCache, callsAnalyzer, req.file, req.sourceDigest);
            return evaluateSemantic(req.file, expression, evaluate, model);
        }
        if (req.kind === "bindings") {
            const model = cachedModel(abs, root, modelCache, analyzer, req.file, typeof req.sourceDigest === "string" ? req.sourceDigest : undefined);
            return "error" in model ? model : { file: model.file };
        }
        if (req.kind === "calls") {
            const model = cachedModel(abs, root, callsCache, callsAnalyzer, req.file, typeof req.sourceDigest === "string" ? req.sourceDigest : undefined);
            return "error" in model ? model : { file: model.file };
        }
        const model = cachedModel(abs, root, spansCache, spansAnalyzer, req.file, typeof req.sourceDigest === "string" ? req.sourceDigest : undefined);
        return "error" in model ? model : { file: model.file };
    }
    return { error: `unknown analysis kind ${JSON.stringify(req.kind)} — known kinds: ${["available", "bindings", "spans", "calls", "project", "structures", ...Object.keys(semanticHandlers)].join(", ")}` };
}
function evaluateSemantic(file, expression, evaluate, model) {
    var _a;
    if (!expression || !evaluate)
        return { semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "unsupported-expression" } };
    if ("error" in model) {
        if (isLimitFailure(model.error))
            throw new HostResourceLimit("semantic model admission");
        return { semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: model.sourceChanged ? "source-changed" : "provider-failure" },
            execution: { modelRequests: model.sourceChanged ? 0 : 1, modelCacheHits: 0 } };
    }
    const execution = { modelRequests: model.cacheHit ? 0 : 1, modelCacheHits: model.cacheHit ? 1 : 0 };
    const value = (_a = model.file.structure.flow.values.find(item => item.id === expression.id && item.start === expression.start && item.end === expression.end)) !== null && _a !== void 0 ? _a : model.file.structure.flow.values.find(item => item.start === expression.start && item.end === expression.end);
    const subject = value === undefined ? undefined : rangeOf(value);
    try {
        return { semantic: evaluate(file, model.source, model.file, expression), execution, ...(subject ? { subject } : {}) };
    }
    catch (error) {
        if (error instanceof HostResourceLimit)
            throw error;
        return { semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "provider-failure" }, execution, ...(subject ? { subject } : {}) };
    }
}
function parseDispositionQuery(value) {
    if (!value || typeof value !== "object")
        return null;
    const consumers = value.consumers;
    return Array.isArray(consumers) && consumers.every(item => typeof item === "string") ? { consumers } : null;
}
function parseValuePathQuery(value) { if (!value || typeof value !== "object")
    return null; const record = value, at = parseExpression(record.at), path = record.path; return at && Array.isArray(path) && path.length > 0 && path.every(item => typeof item === "string") ? { at, path: path } : null; }
function parseResourceQuery(value) { if (!value || typeof value !== 'object')
    return null; const record = value, owner = parseExpression(record.owner), release = record.release; return owner && Array.isArray(release) && release.every(item => typeof item === 'string') ? { owner, release } : null; }
function parseExpression(value) {
    if (!value || typeof value !== "object")
        return null;
    const ref = value;
    return [ref.id, ref.start, ref.end].every(Number.isInteger) ? ref : null;
}
// The shared per-file model lifecycle: read (cache hit on content digest),
// read, compute, cache. Bindings and spans are the same policy over two
// analyzers and two caches.
function cachedModel(abs, root, cache, compute, relFile, expectedDigest) {
    let source;
    let digest;
    // Models contain root-relative file identities. Nested targets can name the
    // same absolute file differently while sharing this host process.
    const cacheKey = root + "\0" + abs;
    try {
        if (!withinDir(fs.realpathSync(abs), fs.realpathSync(root)))
            return { error: "analysis file outside root" };
        source = readBoundedFile(abs, DOCTOR_LIMITS.fileBytes);
        digest = createHash("sha256").update(source).digest("hex");
        if (expectedDigest !== undefined && digest !== expectedDigest) {
            return { error: `source changed during analysis: ${relFile}`, sourceChanged: true };
        }
        const cached = cache.get(cacheKey);
        if (cached && cached.digest === digest)
            return { file: cached.file, source, cacheHit: true };
    }
    catch (error) {
        return { error: error instanceof Error && isLimitFailure(error) ? error.message : `ctx.analysis failed: cannot read ${relFile}` };
    }
    const rel = relativePath(root, abs);
    const r = compute(rel, source);
    if (!r.ok)
        return { error: r.error };
    cache.set(cacheKey, { digest, file: r.file });
    return { file: r.file, source, cacheHit: false };
}
function rangeOf(value) {
    return { start: value.start, end: value.end, line: value.line, column: value.column, endLine: value.endLine, endColumn: value.endColumn };
}
