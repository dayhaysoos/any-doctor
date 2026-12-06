import { BoundedCache, HOST_LIMITS, HostResourceLimit } from "./host-limits.js";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { DOCTOR_LIMITS, readBoundedFile } from "./doctor-limits.js";
import { inventory } from "./file-scope.js";
import * as fs from "fs";
import * as path from "path";
import { ANALYSIS_CAPABILITY_NAMES, checkAnalysisNeeds, SEARCH_REQUEST, SEARCH_RESULT, SEMANTIC_RESULT_VERSION, withinDir } from "./contract.js";
import { maskNonCode } from "./mask.js";
import { UNKNOWN_REASONS } from "./contract.js";
import { RECIPE_DEFINITIONS } from "./recipe-definitions.js";
// The verify harness forces the degraded path per fixture (fixture
// `analysis: "off"`): the loader flips this switch before running that
// fixture's sandbox, and every ctx in the child answers accordingly.
// Nothing else can disable analysis — a run never narrows silently.
let analysisForcedOff = false;
export function setAnalysisDisabled(disabled) {
    analysisForcedOff = disabled;
}
// The loader's skip probe: would a ctx built now see the analysis engine?
// One channel question, cached by the verify loop. A channel-less direct
// loader invocation answers false — no host means no analysis, which is
// the honest answer for a narrowing decision (bindings() still fails
// loudly on a missing channel, exactly like ctx.search).
export function probeAnalysisAvailable(root) {
    if (analysisForcedOff)
        return false;
    try {
        return Boolean(runAnalysis({ kind: "available" }, root).available);
    }
    catch {
        return false;
    }
}
// Production posture (D18): ctx.files.list() excludes test paths — tests
// mimic production shapes without being production reads. The law itself
// (isTestPath) and the run/verify derivation live in contract.ts; a run
// opts back in with --include-tests. ctx.files.read() is never filtered:
// an explicit path is a doctor's deliberate choice.
export function buildCtx(root, opts = {}) {
    const findings = [];
    let findingBytes = 0;
    const sourceCache = new BoundedCache(HOST_LIMITS.sourceCacheBytes);
    const sourceDigests = new Map();
    const analysisFiles = new BoundedCache(HOST_LIMITS.sdkModelCacheBytes);
    const narrowings = new Map();
    const customChecks = new Map();
    const execution = { semanticQueries: 0, modelRequests: 0, modelCacheHits: 0 };
    const digest = (source) => createHash("sha256").update(source).digest("hex");
    function readSource(file) {
        let source = sourceCache.get(file);
        if (source === undefined) {
            const abs = path.resolve(root, file);
            source = readFileWithin(root, file);
            const hash = digest(source), previous = sourceDigests.get(file);
            if (previous !== undefined && previous !== hash)
                throw new Error(`source changed during analysis: ${file}`);
            if (previous === undefined && sourceDigests.size >= HOST_LIMITS.inventoryEntries)
                throw new HostResourceLimit("source digest entries");
            sourceDigests.set(file, hash);
            sourceCache.set(file, source);
        }
        return source;
    }
    let availabilityCache;
    let providerCache;
    let project;
    let fileInventory;
    // The one per-kind fetch with the one guard: availability check (the
    // loud failure names the kind and the needs declaration), channel call,
    // structural unwrap. bindings/spans/calls differ only in kind.
    const analysisFile = (kind, file) => {
        var _a, _b;
        if (analysisForcedOff || !ctx.analysis.available) {
            throw new Error(`ctx.analysis.${kind} requires the analysis engine and it is unavailable`
                + " — check ctx.analysis.available, and declare the check's needs in meta so the report shows the narrowing.");
        }
        execution.modelRequests++;
        const r = runAnalysis({ kind, file, sourceDigest: digest(readSource(file)) }, root);
        if (r.file === undefined || !(kind in r.file)) {
            if ((_a = r.error) === null || _a === void 0 ? void 0 : _a.startsWith("analysis failed")) {
                recordUnknown({ version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "provider-failure" }, file, { capability: kind });
                const empty = kind === "bindings" ? { file, bindings: [] }
                    : kind === "spans" ? { file, spans: [] }
                        : { file, calls: [], functions: [], differences: [], structure: {
                                flow: { values: [], bindings: [], uses: [], loops: [], branches: [], jsxElements: [] },
                                values: [], bindings: [], functions: [], loops: [], directives: [],
                            } };
                analysisFiles.set(`${kind}:${file}`, empty);
                return empty;
            }
            throw new Error((_b = r.error) !== null && _b !== void 0 ? _b : "ctx.analysis failed");
        }
        analysisFiles.set(`${kind}:${file}`, r.file);
        return r.file;
    };
    const cachedAnalysisFile = (kind, file) => {
        const cached = analysisFiles.get(`${kind}:${file}`);
        if (cached)
            execution.modelCacheHits++;
        return (cached !== null && cached !== void 0 ? cached : analysisFile(kind, file));
    };
    function recordUnknown(result, file, context) {
        if (result.status !== "unknown")
            return result;
        const key = JSON.stringify([context.check, context.capability, context.recipe, result.reason]);
        const existing = narrowings.get(key);
        if (existing) {
            existing.occurrences++;
            const affected = existing.files.find(item => item.file === file);
            if (affected)
                affected.occurrences++;
            else
                existing.files.push({ file, occurrences: 1 });
        }
        else
            narrowings.set(key, { ...context, reason: result.reason, occurrences: 1, files: [{ file, occurrences: 1 }] });
        return result;
    }
    function semanticRequest(kind, file, expression, query) {
        execution.semanticQueries++;
        if (analysisForcedOff) {
            return { result: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "analysis-unavailable" } };
        }
        try {
            const response = runAnalysis({ kind, file, expression, query, sourceDigest: digest(readSource(file)) }, root);
            if (response.execution) {
                execution.modelRequests += response.execution.modelRequests;
                execution.modelCacheHits += response.execution.modelCacheHits;
            }
            const result = response.semantic;
            if (result)
                return { result, ...(response.subject ? { subject: response.subject } : {}) };
        }
        catch (error) {
            if (error instanceof Error && error.message.includes("limit exceeded"))
                throw error;
            // The public semantic interface converts host/channel failures to
            // explicit uncertainty; a Doctor run never treats absence as known.
        }
        return { result: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "provider-failure" } };
    }
    function semanticBatch(requests, file) {
        var _a, _b, _c, _d, _e;
        if (!Array.isArray(requests) || requests.length > DOCTOR_LIMITS.batchItems)
            throw new HostResourceLimit("batch items");
        execution.semanticQueries += requests.length;
        if (analysisForcedOff)
            return requests.map(() => ({ semantic: { version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: "analysis-unavailable" } }));
        const response = runAnalysis({ kind: "semantic-batch", file, sourceDigest: digest(readSource(file)), requests }, root);
        if (!response.batch || response.batch.length !== requests.length)
            throw new Error((_a = response.error) !== null && _a !== void 0 ? _a : "invalid semantic batch response");
        for (const item of response.batch) {
            execution.modelRequests += (_c = (_b = item.execution) === null || _b === void 0 ? void 0 : _b.modelRequests) !== null && _c !== void 0 ? _c : 0;
            execution.modelCacheHits += (_e = (_d = item.execution) === null || _d === void 0 ? void 0 : _d.modelCacheHits) !== null && _e !== void 0 ? _e : 0;
        }
        return response.batch;
    }
    const recipes = {};
    recipes.batch = (file, requests) => {
        if (!Array.isArray(requests) || requests.length > DOCTOR_LIMITS.batchItems)
            throw new HostResourceLimit("batch items");
        const operations = requests.map(item => {
            if (!item || !Object.hasOwn(RECIPE_DEFINITIONS, item.name) || !item.finding || typeof item.finding.rule !== "string")
                throw new Error("invalid recipe batch item");
            return { kind: RECIPE_DEFINITIONS[item.name].kind, expression: item.expression, query: item.query };
        });
        return semanticBatch(operations, file).map((response, i) => {
            const item = requests[i];
            return reportRecipe(item.name, file, item.query, item.finding, {
                result: response.semantic, subject: response.subject,
            });
        });
    };
    for (const definition of Object.values(RECIPE_DEFINITIONS)) {
        Object.assign(recipes, { [definition.method]: (file, expression, query, finding) => recipe(definition.name, file, expression, query, finding) });
    }
    const ctx = {
        root,
        files: {
            list(exts) {
                return inventory(root, exts).files.filter(f => f.role !== "generated" && (opts.includeTests || f.role !== "test")).map(f => f.file).sort();
            },
            inventory() {
                return fileInventory !== null && fileInventory !== void 0 ? fileInventory : (fileInventory = inventory(root, [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cts", ".cjs"]));
            },
            read(relativePath) {
                return readSource(relativePath);
            },
            readMasked(relativePath) {
                return maskNonCode(readSource(relativePath));
            },
        },
        search: {
            pattern(pattern, language = "TypeScript") {
                return runSearch({ op: "pattern", pattern }, language, root, opts.includeTests);
            },
            rule(query, language = "TypeScript") {
                return runSearch({ op: "rule", rule: validateRuleQuery(query) }, language, root, opts.includeTests);
            },
            rules(queries, language = "TypeScript") {
                return runSearch({ op: "rules", rules: validateNamedRuleQueries(queries) }, language, root, opts.includeTests);
            },
        },
        analysis: {
            consumers(file) {
                var _a;
                if (!ctx.analysis.available)
                    throw new Error("consumer analysis unavailable");
                if (!project) {
                    const response = runAnalysis({ kind: "project" }, root);
                    if (!response.project)
                        throw new Error((_a = response.error) !== null && _a !== void 0 ? _a : "consumer analysis failed");
                    project = response.project;
                    for (const [file, hash] of sourceDigests)
                        if (project.coverage.sourceDigests[file] && hash !== project.coverage.sourceDigests[file])
                            throw new Error(`source changed during consumer analysis: ${file}`);
                }
                if (!(file in project.files))
                    throw new Error(`consumer analysis outside captured inventory: ${file}`);
                return { exports: project.files[file], coverage: project.coverage };
            },
            structures(file) {
                var _a;
                if (!ctx.analysis.available)
                    throw new Error("function structure analysis unavailable");
                const response = runAnalysis({ kind: "structures", file, sourceDigest: digest(readSource(file)) }, root);
                if (!response.structures)
                    throw new Error((_a = response.error) !== null && _a !== void 0 ? _a : "function structure analysis failed");
                return response.structures;
            },
            // One channel question, cached per ctx — availability is cheap and
            // honest data, never a guess. The verify harness's forced-off
            // switch (fixture `analysis: "off"`) overrides a present engine so
            // the degraded path is pinnable anywhere.
            get available() {
                if (availabilityCache === undefined) {
                    // No host channel → no analysis: the honest answer for a
                    // narrowing decision, not a crash (bindings() is the loud path).
                    try {
                        const response = runAnalysis({ kind: "available" }, root);
                        availabilityCache = Boolean(response.available);
                        providerCache = response.provider;
                    }
                    catch {
                        availabilityCache = false;
                    }
                }
                return availabilityCache && !analysisForcedOff;
            },
            bindings(file) {
                return cachedAnalysisFile("bindings", file);
            },
            spans(file) {
                return cachedAnalysisFile("spans", file);
            },
            calls(file) {
                return cachedAnalysisFile("calls", file);
            },
            callIdentityBatch(file, requests) {
                if (!Array.isArray(requests) || requests.length > DOCTOR_LIMITS.batchItems)
                    throw new HostResourceLimit("batch items");
                return semanticBatch(requests.map(item => ({ kind: "call-identity", expression: item === null || item === void 0 ? void 0 : item.expression, query: item === null || item === void 0 ? void 0 : item.query })), file)
                    .map(response => recordUnknown(response.semantic, file, { capability: "identity" }));
            },
            callIdentity(file, expression, query) {
                return recordUnknown(semanticRequest("call-identity", file, expression, query).result, file, { capability: "identity" });
            },
            identity(file, expression, query) {
                return recordUnknown(semanticRequest("identity", file, expression, query).result, file, { capability: "identity" });
            },
            valueAtPath(file, subject, query) {
                // Value Path is a reusable fact, not a policy decision. The Doctor
                // decides which Check (if any) an unknown answer narrows, so a generic
                // lookup cannot add a duplicate unscoped coverage entry here.
                return semanticRequest("value-path", file, subject, query).result;
            },
            valueDisposition(file, expression, query) {
                return recordUnknown(semanticRequest("value-disposition", file, expression, query).result, file, { capability: "value-disposition" });
            },
            resourceLifetime(file, acquisition, query) {
                return recordUnknown(semanticRequest("resource-lifetime", file, acquisition, query).result, file, { capability: "resource-lifetime" });
            },
            optionPresence(file, call, query) {
                return recordUnknown(semanticRequest("option-presence", file, call, query).result, file, { capability: "option-presence" });
            },
        },
        recipes,
        report: {
            finding(f) {
                findingBytes += Buffer.byteLength(JSON.stringify(f));
                if (findings.length >= DOCTOR_LIMITS.reportCount || findingBytes > DOCTOR_LIMITS.reportBytes)
                    throw new HostResourceLimit("report output");
                findings.push(f);
            },
            narrowing(n) {
                var _a;
                if (!n || typeof n !== "object" || Object.keys(n).some(key => !["check", "file", "reason", "capability"].includes(key))
                    || typeof n.check !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(n.check)
                    || !UNKNOWN_REASONS.includes(n.reason)
                    || (n.capability !== undefined && (typeof n.capability !== "string" || !n.capability.length))) {
                    throw new Error("invalid custom narrowing: expected check, relative file, structured reason and optional capability");
                }
                if (typeof n.file !== "string" || !n.file.length || /[\\\\:\x00-\x1f]/.test(n.file)
                    || path.isAbsolute(n.file) || n.file.split("/").some(part => !part || part === "." || part === "..")) {
                    throw new Error("invalid custom narrowing: file must be a normalized relative path");
                }
                // Reuse confinement and snapshot validation, including realpath containment.
                readSource(n.file);
                const capabilities = (_a = customChecks.get(n.check)) !== null && _a !== void 0 ? _a : new Set();
                if (n.capability !== undefined)
                    capabilities.add(n.capability);
                customChecks.set(n.check, capabilities);
                recordUnknown({ version: SEMANTIC_RESULT_VERSION, status: "unknown", reason: n.reason }, n.file, { check: n.check, ...(n.capability !== undefined ? { capability: n.capability } : {}) });
            },
        },
    };
    function recipe(recipeName, file, expression, query, finding) {
        const kind = RECIPE_DEFINITIONS[recipeName].kind;
        return reportRecipe(recipeName, file, query, finding, semanticRequest(kind, file, expression, query));
    }
    function reportRecipe(recipeName, file, query, finding, response) {
        var _a;
        const context = { check: finding.rule, recipe: recipeName };
        const result = response.result;
        if (result.status === 'known' && result.value === 'report' || result.status === 'unknown' && ((_a = query.reportUnknown) === null || _a === void 0 ? void 0 : _a.includes(result.reason))) {
            const subject = response.subject;
            if (!subject)
                return recordUnknown({ version: SEMANTIC_RESULT_VERSION, status: 'unknown', reason: 'source-changed' }, file, context);
            ctx.report.finding({ rule: finding.rule, file, line: subject.line, column: subject.column, evidence: { endLine: subject.endLine, endColumn: subject.endColumn }, ...(finding.message ? { message: finding.message } : {}) });
        }
        return recordUnknown(result, file, context);
    }
    return { ctx, getFindings: () => findings.slice(), getAnalysisCoverage: () => {
            if (project) {
                const files = inventory(root, [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cts", ".cjs", ".json"]).files;
                if (JSON.stringify(files) !== JSON.stringify(project.coverage.inventory.files))
                    throw new Error("source inventory changed during consumer analysis");
                for (const [file, expected] of Object.entries(project.coverage.sourceDigests))
                    if (digest(readFileWithin(root, file)) !== expected)
                        throw new Error(`source changed during consumer analysis: ${file}`);
            }
            return project === null || project === void 0 ? void 0 : project.coverage;
        }, getSemanticReport: (meta) => {
            var _a, _b;
            const checks = (_a = meta.checks) !== null && _a !== void 0 ? _a : [], capabilityNames = [...new Set(checks.flatMap(check => checkAnalysisNeeds(check)))], recipeDeclarations = checks.flatMap(check => check.recipe ? [{ check: check.id, name: check.recipe.name }] : []);
            // Metadata is authoritative at the run boundary, before any report is serialized.
            for (const [id, capabilities] of customChecks) {
                const check = checks.find(check => check.id === id);
                if (!check)
                    throw new Error(`invalid custom narrowing: undeclared check ${id}`);
                const needs = checkAnalysisNeeds(check);
                if (!needs.length)
                    throw new Error(`invalid custom narrowing: check ${id} must declare semantic needs`);
                for (const capability of capabilities)
                    if (!needs.includes(capability)) {
                        throw new Error(`invalid custom narrowing: undeclared capability ${capability} for ${id}`);
                    }
            }
            if (!capabilityNames.length && !recipeDeclarations.length && !narrowings.size)
                return undefined;
            for (const [file, hash] of sourceDigests) {
                try {
                    if (digest(readFileWithin(root, file)) !== hash)
                        recordUnknown({ version: SEMANTIC_RESULT_VERSION, status: 'unknown', reason: 'source-changed' }, file, { capability: 'source-integrity' });
                }
                catch {
                    recordUnknown({ version: SEMANTIC_RESULT_VERSION, status: 'unknown', reason: 'source-changed' }, file, { capability: 'source-integrity' });
                }
            }
            const available = ctx.analysis.available;
            // This provider implements these public analysis methods. Unknown capability
            // names must not inherit the provider's overall availability by accident.
            const supported = new Set(ANALYSIS_CAPABILITY_NAMES);
            const capabilityAvailable = (name) => available && supported.has(name);
            const unavailableReason = (_b = providerCache === null || providerCache === void 0 ? void 0 : providerCache.reason) !== null && _b !== void 0 ? _b : "analysis engine unavailable";
            const provider = providerCache !== null && providerCache !== void 0 ? providerCache : { id: "any-doctor/syntax-flow", version: "1", available, ...(!available ? { reason: unavailableReason } : {}), dependencies: [] };
            const synthesized = [];
            for (const check of checks.filter(check => checkAnalysisNeeds(check).some(name => !capabilityAvailable(name)))) {
                if (check.recipe)
                    synthesized.push({ check: check.id, recipe: check.recipe.name, reason: "analysis-unavailable", occurrences: 0, files: [] });
                else if (checkAnalysisNeeds(check).length)
                    synthesized.push({ check: check.id, reason: "analysis-unavailable", occurrences: 0, files: [] });
            }
            const narrowed = [...narrowings.values(), ...synthesized];
            return { protocolVersion: SEMANTIC_RESULT_VERSION, provider, capabilities: capabilityNames.map(name => ({ name, available: capabilityAvailable(name), ...(!capabilityAvailable(name) ? { reason: supported.has(name) ? unavailableReason : "unsupported analysis capability" } : {}) })), recipes: recipeDeclarations.map(item => ({ ...item, available, ...(!available ? { reason: unavailableReason } : {}) })), narrowed, incomplete: narrowed.length > 0, execution: { ...execution } };
        } };
}
function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// The one read with one guard: an explicit path is a doctor's deliberate
// choice (never test-path filtered), but it must stay inside the repo —
// both read and readMasked pass through here, through the strict
// containment form (withinDir in contract.ts; no mktemp anchor carve-out
// — a repo root is a directory, not a prefix).
function readFileWithin(root, relativePath) {
    const abs = path.resolve(root, relativePath);
    if (!withinDir(abs, root)) {
        throw new Error(`ctx.files read escapes the repo root: ${relativePath}`);
    }
    if (!withinDir(fs.realpathSync(abs), fs.realpathSync(root)))
        throw new Error(`ctx.files read escapes the repo root: ${relativePath}`);
    return readBoundedFile(abs, DOCTOR_LIMITS.fileBytes);
}
// Rule queries are curated (D20 Stage 1): pattern + inside, nothing else.
// Validation runs BEFORE the host is asked, and errors teach — an agent
// that misspells a key gets the allowed list and the nearest match, not
// a rule that silently matches nothing (the repair log's silent-schema
// lesson, refused at the seam this time).
const RULE_KEYS = ["pattern", "inside"];
const INSIDE_KEYS = ["pattern", "stopBy"];
function validateRuleQuery(query) {
    if (typeof query !== "object" || query === null || Array.isArray(query)) {
        throw new Error('ctx.search.rule needs a query object: { pattern, inside? }');
    }
    const record = query;
    for (const key of Object.keys(record)) {
        if (!RULE_KEYS.includes(key)) {
            throw new Error(`ctx.search.rule: unknown key "${key}"${didYouMean(key, RULE_KEYS)} — allowed: ${RULE_KEYS.join(", ")}`);
        }
    }
    const pattern = record.pattern;
    if (typeof pattern !== "string" || pattern === "") {
        throw new Error('ctx.search.rule needs a "pattern" string (the structural pattern to match)');
    }
    const out = { pattern };
    const inside = record.inside;
    if (inside !== undefined) {
        if (typeof inside !== "object" || inside === null || Array.isArray(inside)) {
            throw new Error('ctx.search.rule: "inside" must be an object: { pattern, stopBy? }');
        }
        for (const key of Object.keys(inside)) {
            if (!INSIDE_KEYS.includes(key)) {
                throw new Error(`ctx.search.rule: unknown key "${key}" inside "inside"${didYouMean(key, INSIDE_KEYS)} — allowed: ${INSIDE_KEYS.join(", ")}`);
            }
        }
        const inner = inside;
        if (typeof inner.pattern !== "string" || inner.pattern === "") {
            throw new Error('ctx.search.rule: "inside" needs a "pattern" string (the enclosing construct)');
        }
        if (inner.stopBy !== undefined && inner.stopBy !== "end" && inner.stopBy !== "neighbor") {
            throw new Error(`ctx.search.rule: "inside.stopBy" must be "end" or "neighbor" — got ${JSON.stringify(inner.stopBy)} (default is "end")`);
        }
        out.inside = { pattern: inner.pattern, ...(inner.stopBy !== undefined ? { stopBy: inner.stopBy } : {}) };
    }
    return out;
}
function didYouMean(got, allowed) {
    const near = allowed.find((a) => a.includes(got) || got.includes(a) || levenshtein(got, a) <= 2);
    return near && near !== got ? ` — did you mean "${near}"?` : "";
}
// The multi-rule batch: same curation as a single rule, plus ids —
// unique, non-empty strings, because every match comes back tagged with
// the id of the rule that found it.
function validateNamedRuleQueries(queries) {
    if (!Array.isArray(queries) || queries.length === 0) {
        throw new Error("ctx.search.rules needs a non-empty array of named rules: [{ id, pattern, inside? }]");
    }
    const seen = new Set();
    return queries.map((q) => {
        if (typeof q !== "object" || q === null) {
            throw new Error('ctx.search.rules: each rule must be an object { id, pattern, inside? }');
        }
        const record = q;
        for (const key of Object.keys(record)) {
            if (!["id", ...RULE_KEYS].includes(key)) {
                throw new Error(`ctx.search.rules: unknown key "${key}"${didYouMean(key, RULE_KEYS)} — allowed: id, ${RULE_KEYS.join(", ")}`);
            }
        }
        if (typeof record.id !== "string" || record.id === "") {
            throw new Error('ctx.search.rules: every rule needs an "id" string — matches come back tagged with it');
        }
        if (seen.has(record.id)) {
            throw new Error(`ctx.search.rules: duplicate id "${record.id}" — ids must be unique`);
        }
        seen.add(record.id);
        const validated = validateRuleQuery({ pattern: record.pattern, ...(record.inside !== undefined ? { inside: record.inside } : {}) });
        return { id: record.id, ...validated };
    });
}
function levenshtein(a, b) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
        let prev = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j += 1) {
            const tmp = row[j];
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = tmp;
        }
    }
    return row[b.length];
}
function runSearch(query, language, root, includeTests) {
    var _a;
    let response;
    try {
        const body = query.op === "rule"
            ? { op: query.op, rule: query.rule, language, root, includeTests }
            : query.op === "rules"
                ? { op: query.op, rules: query.rules, language, root, includeTests }
                : { op: query.op, pattern: query.pattern, language, root, includeTests };
        fs.writeSync(3, SEARCH_REQUEST + JSON.stringify(body) + "\n");
        response = readSearchResponse();
    }
    catch (e) {
        throw new Error(`ctx.search is unavailable — no search host on this channel (${e instanceof Error ? e.message : String(e)}). `
            + "Doctors run through any-doctor; a bare doctor-loader.mjs invocation has no host.");
    }
    if (response.error !== undefined) {
        const detail = query.op === "rule"
            ? `${response.error}\nquery: ${JSON.stringify(query.rule)}`
            : query.op === "rules"
                ? `${response.error}\nrules: ${JSON.stringify(query.rules.map((r) => r.id))}`
                : response.error;
        throw new Error(detail);
    }
    return toMatches((_a = response.matches) !== null && _a !== void 0 ? _a : [], root);
}
function runAnalysis(body, root) {
    let response;
    try {
        fs.writeSync(3, SEARCH_REQUEST + JSON.stringify({ op: "analysis", ...body, root }) + "\n");
        response = readSearchResponse();
    }
    catch (e) {
        throw new Error(`ctx.analysis is unavailable — no host on this channel (${e instanceof Error ? e.message : String(e)}). `
            + "Doctors run through any-doctor; a bare doctor-loader.mjs invocation has no host.");
    }
    return response;
}
function readSearchResponse() {
    const chunk = Buffer.alloc(65536);
    const decoder = new StringDecoder("utf8");
    let bytes = 0;
    let buffer = "";
    for (;;) {
        const n = fs.readSync(0, chunk, 0, chunk.length, null);
        if (n === 0)
            throw new Error("search host channel closed");
        if ((bytes += n) > DOCTOR_LIMITS.responseBytes)
            throw new HostResourceLimit("SDK response frame");
        buffer += decoder.write(chunk.subarray(0, n));
        const nl = buffer.indexOf("\n");
        if (nl !== -1) {
            const line = buffer.slice(0, nl);
            if (line.startsWith(SEARCH_RESULT)) {
                return JSON.parse(line.slice(SEARCH_RESULT.length));
            }
            buffer = buffer.slice(nl + 1);
        }
    }
}
// The engine's raw match becomes the doctor's Match: extent and captures
// kept, sigils stripped ($$$ARGS arrives as captures.ARGS — an array for
// multi-metavariables, a single Capture otherwise). Lines are 1-based;
// columns pass through as the engine reports them, as they always have.
function toMatches(raw, root, includeTests) {
    return raw.map(m => {
        var _a, _b, _c, _d, _e, _f, _g, _h, _j;
        const captures = capturesOf(m);
        return {
            file: (m.file || "").replace(new RegExp("^" + escapeRegExp(root) + "/"), ""),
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
