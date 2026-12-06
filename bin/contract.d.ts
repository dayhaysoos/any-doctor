import type { FileInventory } from "./file-scope.js";
import type { RegisteredRecipeMethods, RegisteredRecipeName, RegisteredRecipeProfileDeclaration } from "./recipe-definitions.js";
import type { ProjectConsumers, ExportConsumers } from "./project-consumers.js";
import type { FunctionStructure } from "./function-structure.js";
export type Severity = "error" | "warning" | "info";
export declare const SEVERITY_ORDER: Severity[];
export declare function severityRank(s: Severity): number;
export interface CheckMeta {
    id: string;
    description: string;
    severity?: Severity;
    impact?: string;
    why?: string;
    fix?: string;
    /** Analysis capabilities this check uses at full power; without them it
     * narrows and says so in the report (D20's honest degradation). v1
     * vocabulary: ["bindings"], ["spans"]. Recipes imply their required
     * capabilities; needs adds any additional requirements. */
    needs?: string[];
    /** One sentence: the observable condition this check establishes. Not the
     *  consequence ("this is unsafe") - the thing actually detected. */
    claim?: string;
    /** Innocent lookalike shapes that must remain silent (corpus candidates). */
    lookalikes?: string[];
    /** When required analysis is unavailable, run a partial check ("narrow")
     * or abstain ("skip"). Both are recorded as unmeasured coverage. */
    onUnknown?: "narrow" | "skip";
    /** Unit counted by certification; occurrence checks require a two-location witness. */
    reportingUnit?: "occurrence" | "file" | "project";
    /** Semantic revision of this check's MEANING, authored by hand: bump it
     *  when the check detects something different; cosmetic doctor edits do
     *  not bump it. Recorded decisions stay compatible while the revision is
     *  unchanged; without a revision, the whole-program digest governs (and
     *  any doctor edit resurfaces decisions — the churn revision prevents). */
    revision?: number;
    /** Selects a maintained SDK challenge profile and records the confined,
     * serializable recipe configuration certification must exercise. */
    recipe?: RecipeProfileDeclaration;
}
export interface DoctorMeta {
    id: string;
    description: string;
    severity: Severity;
    category?: string;
    blindSpots?: string[];
    checks?: CheckMeta[];
}
export interface ReportGroup {
    analysisCoverage?: ProjectConsumers["coverage"];
    semantic?: SemanticRunReport;
    programName: string;
    meta: DoctorMeta;
    findings: Finding[];
}
export declare const DEFAULT_EXTS: string[];
export declare const SEARCH_LANGUAGES: readonly ["TypeScript", "JavaScript"];
export type SearchLanguage = (typeof SEARCH_LANGUAGES)[number];
export declare function isSearchLanguage(value: unknown): value is SearchLanguage;
export declare function inertText(text: string): string;
export declare function inertData(value: unknown): unknown;
/** Every reason `value` is not a DoctorMeta; empty when it is one. */
export declare function metaProblems(value: unknown): string[];
/** Every reason `value` is not a Finding; empty when it is one. */
export declare function findingProblems(value: unknown): string[];
export declare const SCAFFOLD_TODO = "__ANY_DOCTOR_TODO__";
export interface CrashedDoctor {
    id: string;
    detail: string;
}
export interface RunOutcome {
    groups: ReportGroup[];
    crashed: CrashedDoctor[];
    broken?: CrashedDoctor[];
    skippedUnsafe: string[];
    doctorPaths: ReadonlyMap<string, string>;
    fileCount: number;
    durationMs: number;
    targetDir: string;
    /** Could the identity engine power this run? (D20 Stage 2) — checks
     * that declared `needs` render "narrowed" when false. */
    analysisAvailable?: boolean;
}
export declare function cohortFileCount(counts: number[]): number;
export interface FindingEvidence {
    /** The expression's last line (1-based, same convention as `line`). */
    endLine: number;
    /** Exclusive end column on that line (0-based); omitted = through EOL. */
    endColumn?: number;
}
export interface Finding {
    rule?: string;
    file: string;
    line: number;
    column?: number;
    message?: string;
    severity?: Severity;
    /** Optional evidence range covering the whole flagged expression — the
     *  host validates it against the source and digests the covered span, so
     *  an edit on a continuation line of a multiline expression still breaks
     *  identity. Omit it and identity falls back to the flagged line alone
     *  (line-scoped: explicitly weaker, surfaced as such). */
    evidence?: FindingEvidence;
}
export interface Match {
    file: string;
    line: number;
    column: number;
    text: string;
    endLine?: number;
    endColumn?: number;
    captures?: Record<string, Capture | Capture[]>;
    ruleId?: string;
}
export interface Capture {
    text: string;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
}
export interface RuleQuery {
    pattern: string;
    inside?: RuleInside;
}
export interface RuleInside {
    pattern: string;
    stopBy?: "end" | "neighbor";
}
export interface NamedRuleQuery {
    id: string;
    pattern: string;
    inside?: RuleInside;
}
export interface BindingRef {
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
    write: boolean;
}
export interface BindingInfo {
    name: string;
    kind: string;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
    references: BindingRef[];
    /** Named-exported from this module — computed from the export AST, not
     *  text: every declarator of an export statement, specifiers, defaults. */
    exported?: boolean;
    /** Declared in an object pattern with a rest sibling — the intentional
     *  omission idiom (`const { secret: _s, ...safe } = x`). Not dead code. */
    excluded?: boolean;
}
export interface AnalysisFile {
    file: string;
    bindings: BindingInfo[];
}
export interface SpanInfo {
    kind: "function" | "function-expression" | "method" | "arrow" | "class";
    name: string | null;
    async: boolean;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
}
export interface AnalysisSpans {
    file: string;
    spans: SpanInfo[];
}
/** Generic syntax facts. Offsets are UTF-16, ends exclusive; no framework policy. */
export interface SourceRange {
    start: number;
    end: number;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
}
export interface CallTarget {
    root: string | null;
    members: string[];
    /** Declaration identifier offset, null for an unresolved/global receiver. */
    binding: number | null;
    source?: string;
    importedName?: string;
    reassigned?: boolean;
}
export interface CallInfo extends SourceRange {
    target: CallTarget;
    usage: "discarded" | "awaited" | "returned" | "stored" | "passed" | "unknown";
    functionStart: number | null;
    resultBinding?: number;
    /** Exclusive end offset of a call used as this call's receiver. */
    receiverCall?: number;
    /** ID in structure.flow.values of the member call's receiver expression.
     * Not a source offset, call-end ID, or binding ID. Transparent wrappers share
     * their runtime value's identity; receiverCall remains available to older clients. */
    receiverValue?: number;
    memberRange?: SourceRange;
    arguments: SourceRange[];
}
export interface FunctionInfo extends SourceRange {
    parameters: (number | null)[];
    registration?: {
        target: CallTarget;
        property: string | null;
        argument: number;
    };
}
export interface OperandInfo {
    call?: number;
    binding?: number;
}
/** Structural value facts: offsets link facts; unknown shapes never imply absence. */
export interface ValueFact {
    start: number;
    kind: "unknown" | "alias" | "literal" | "reference" | "object" | "array" | "call" | "function" | "choice";
    literal?: string | number | boolean;
    target?: CallTarget;
    value?: number;
    alternatives?: number[];
    elements?: {
        value: number;
        spread: boolean;
        index: number;
    }[];
    properties?: {
        name: string | null;
        spread: boolean;
        accessor: boolean;
        value: number;
    }[];
}
export interface ValueBinding {
    mutated?: boolean;
    escapes?: CallTarget[];
    /** Ordered sites let semantic queries answer at one observation without
     * treating later writes as if they had already happened. */
    writes?: {
        value?: number;
        functionStart: number | null;
        start?: number;
    }[];
    mutationSites?: number[];
    escapeSites?: {
        start: number;
        target: CallTarget;
        path?: string[];
        immutable?: boolean;
    }[];
    /** Opaque method calls that may mutate the receiver. Kept separate from
     * argument ownership transfer so identity-oriented analyses do not treat
     * every method use as losing the receiver binding. */
    opaqueCallSites?: number[];
    binding: number;
    initializer?: number;
    path?: string[];
    reassigned?: boolean;
    types?: {
        target: CallTarget;
        members?: string[];
    }[];
    parameter?: {
        functionStart: number;
        index: number;
    };
}
export interface CallStructure {
    flow: import("./value-flow.js").ValueFlow;
    values: ValueFact[];
    bindings: ValueBinding[];
    functions: {
        start: number;
        returns: number[];
        unknownReturn: boolean;
    }[];
    loops: (SourceRange & {
        functionStart: number | null;
        tailExit?: 'return' | 'throw' | 'continue' | 'break';
    })[];
    directives: string[];
}
export interface AnalysisCalls {
    structure: CallStructure;
    file: string;
    calls: CallInfo[];
    functions: FunctionInfo[];
    differences: (SourceRange & {
        functionStart: number | null;
        left: OperandInfo;
        right: OperandInfo;
    })[];
}
/** Doctor SDK semantic results are versioned, JSON-safe answers tied to the
 * exact source snapshot analyzed. Unknown is never absence. */
export declare const SEMANTIC_RESULT_VERSION: 1;
export declare const ANALYSIS_CAPABILITY_NAMES: readonly ["bindings", "spans", "calls", "identity", "value-path", "value-disposition", "resource-lifetime", "option-presence", "consumers", "structures"];
export type AnalysisCapabilityName = typeof ANALYSIS_CAPABILITY_NAMES[number];
export declare const UNKNOWN_REASONS: readonly ["analysis-unavailable", "provider-failure", "unsupported-expression", "outside-owner", "unresolved-identity", "source-changed"];
export type UnknownReason = typeof UNKNOWN_REASONS[number];
/** One observed custom-check uncertainty; counts are owned by the host. */
export interface CustomNarrowing {
    check: string;
    file: string;
    reason: UnknownReason;
    capability?: string;
}
export interface SemanticEvidence {
    kind: "expression" | "binding" | "alias";
    file: string;
    sourceDigest: string;
    range: SourceRange;
    relationship?: string;
}
export type SemanticResult<T> = {
    version: typeof SEMANTIC_RESULT_VERSION;
    status: "known";
    value: T;
    evidence: SemanticEvidence[];
} | {
    version: typeof SEMANTIC_RESULT_VERSION;
    status: "unknown";
    reason: UnknownReason;
    evidence?: SemanticEvidence[];
};
export interface ExpressionRef {
    id: number;
    start: number;
    end: number;
}
export interface ValuePathQuery {
    at: ExpressionRef;
    path: string[];
}
export type ValuePathValue = {
    state: "present";
    expression: ExpressionRef;
    constant?: string | number | boolean | null;
} | {
    state: "absent";
};
export interface IdentityQuery {
    globals?: string[];
    imports?: {
        source: string;
        names: string[];
    }[];
}
export type IdentityOrigin = {
    kind: "global";
    name: string;
} | {
    kind: "import";
    source: string;
    name: string;
} | {
    kind: "local";
    binding: number;
};
export interface IdentityValue {
    matches: boolean;
    origin: IdentityOrigin;
}
export interface ValueDispositionQuery {
    consumers: string[];
}
export type ValueDisposition = "consumed" | "transferred" | "discarded";
export interface ResourceLifetimeQuery {
    release: string[];
    owner: ExpressionRef;
}
export type ResourceLifetime = "released" | "unreleased";
export interface OptionPresenceQuery {
    option: string;
    sources: string[];
}
export type OptionPresence = "present" | "absent";
export type RecipeDecision = "report" | "clear";
export interface RecipeFinding {
    rule: string;
    message?: string;
}
export type { UnhandledValueRecipeQuery } from "./recipes/unhandled-value.js";
export type { ResourceWithoutReleaseRecipeQuery } from "./recipes/resource-without-release.js";
export type { RequiredOptionRecipeQuery } from "./recipes/required-option.js";
export type { ForbiddenCallRecipeQuery } from "./recipes/forbidden-call.js";
export type RecipeName = RegisteredRecipeName;
export type RecipeProfileDeclaration = RegisteredRecipeProfileDeclaration;
export interface SemanticProviderProvenance {
    id: string;
    version: string;
    available: boolean;
    reason?: string;
    dependencies: {
        id: string;
        version: string;
    }[];
}
export interface SemanticAvailability {
    name: string;
    available: boolean;
    reason?: string;
}
export interface SemanticRecipeAvailability extends SemanticAvailability {
    check: string;
}
export interface SemanticNarrowing {
    check?: string;
    capability?: string;
    recipe?: RecipeName;
    reason: UnknownReason;
    occurrences: number;
    files: {
        file: string;
        occurrences: number;
    }[];
}
/** Host-owned account of the semantic engine used by one doctor run. */
export interface SemanticRunReport {
    protocolVersion: typeof SEMANTIC_RESULT_VERSION;
    provider: SemanticProviderProvenance;
    capabilities: SemanticAvailability[];
    recipes: SemanticRecipeAvailability[];
    narrowed: SemanticNarrowing[];
    incomplete: boolean;
    execution: {
        semanticQueries: number;
        modelRequests: number;
        modelCacheHits: number;
    };
}
export interface DoctorCtx {
    root: string;
    files: {
        list(exts?: string[]): string[];
        /** All authorized reference evidence, independently of diagnostic test policy. */
        inventory(): FileInventory;
        read(relativePath: string): string;
        readMasked(relativePath: string): string;
    };
    search: {
        pattern(pattern: string, language?: SearchLanguage): Match[];
        rule(query: RuleQuery, language?: SearchLanguage): Match[];
        /** Many named rules, one engine invocation. Matches carry `ruleId`.
         * Prefer this over N `rule()` calls — each call is a process spawn. */
        rules(queries: NamedRuleQuery[], language?: SearchLanguage): Match[];
    };
    analysis: {
        /** Honest yes/no: is the identity engine installed? Cheap and cached.
         * Checks that narrow without it declare `needs` on their CheckMeta and
         * the report says "narrowed". */
        readonly available: boolean;
        /** One file in, its whole identity model out: every binding with its
         * declaration span and all references (positions + read/write).
         * Throws loudly when unavailable — check `available` first. */
        bindings(file: string): AnalysisFile;
        /** One file in, every function-like span out (functions, methods,
         * arrows, classes) with decl-name, asyncness, and extent — an AST
         * fact, not a brace-count. Throws loudly when unavailable. */
        spans(file: string): AnalysisSpans;
        /** Calls, immediate uses, callback registrations and subtraction operands. */
        calls(file: string): AnalysisCalls;
        /** Resolve one captured expression through immutable aliases. Local and
         * shadowed lookalikes are known non-matches; unresolved targets are unknown. */
        identity(file: string, expression: ExpressionRef, query: IdentityQuery): SemanticResult<IdentityValue>;
        /** Whole-call identity with shared candidate classification. Known nonmatches
         * do not narrow; unsupported possible matches remain unknown. Needs identity. */
        callIdentity(file: string, expression: ExpressionRef, query: IdentityQuery): SemanticResult<{
            matches: boolean;
        }>;
        /** Up to 128 independent questions against one captured file, in input order. */
        callIdentityBatch(file: string, requests: {
            expression: ExpressionRef;
            query: IdentityQuery;
        }[]): SemanticResult<{
            matches: boolean;
        }>[];
        /** Resolve one static property path through supported local aliases and
         * ordered object spreads as it exists at an exact observation site. */
        valueAtPath(file: string, subject: ExpressionRef, query: ValuePathQuery): SemanticResult<ValuePathValue>;
        /** Classify what supported local flow establishes for one exact value.
         * Awaiting an ordinary array does not consume the promises it contains. */
        valueDisposition(file: string, expression: ExpressionRef, query: ValueDispositionQuery): SemanticResult<ValueDisposition>;
        /** Match an acquisition's exact handles to releases executed by the
         * owner's returned cleanup. Conditional or opaque cleanup stays unknown. */
        resourceLifetime(file: string, acquisition: ExpressionRef, query: ResourceLifetimeQuery): SemanticResult<ResourceLifetime>;
        /** Establish an option on the actual call input through supported ordered
         * objects, spreads and constructors. Unsupported object flow is unknown. */
        optionPresence(file: string, call: ExpressionRef, query: OptionPresenceQuery): SemanticResult<OptionPresence>;
        consumers(file: string): {
            exports: ExportConsumers[];
            coverage: ProjectConsumers["coverage"];
        };
        structures(file: string): FunctionStructure[];
    };
    /** Serializable, host-maintained compositions. A reported occurrence uses
     * the exact subject range; unknown results never report. */
    recipes: RegisteredRecipeMethods;
    report: {
        finding(f: Finding): void;
        /** Coverage only: aggregate an unresolved occurrence without creating a finding. */
        narrowing(n: CustomNarrowing): void;
    };
}
export interface ExpectedFinding {
    rule?: string;
    file: string;
    line: number;
    /** Omitted columns preserve legacy line-only expectations. */
    column?: number;
}
export interface Fixture {
    name: string;
    seed: Record<string, string>;
    expected: ExpectedFinding[];
    /** Which analysis mode this fixture pins (D20 Stage 2): "on" (default)
     * runs with the identity engine — and skips with a named notice when it
     * is not installed in the environment; "off" forces the degraded path,
     * pinning the narrowed behavior a check falls back to. */
    analysis?: "on" | "off";
    /** Omitted preserves legacy fixtures; false exercises ordinary scan defaults. */
    includeTests?: boolean;
}
export declare const PROTOCOL_VERSION = 1;
export declare const RESULT_SENTINEL = "###ANY_DOCTOR_V1###";
export declare const SEARCH_REQUEST = "###ANY_DOCTOR_SEARCH###";
export declare const SEARCH_RESULT = "###ANY_DOCTOR_SEARCH_RESULT###";
export type SearchOp = "pattern" | "rule" | "rules" | "analysis";
export declare function decodeSearchOp(op: unknown): {
    op: SearchOp;
} | {
    error: string;
};
export type Mode = {
    kind: "run";
    root: string;
    includeTests?: boolean;
} | {
    kind: "verify";
    fixtures: string;
} | {
    kind: "meta";
};
export declare function modeArgs(mode: Mode, programPath: string): string[];
export declare function decodeLoaderArgs(argv: string[]): {
    program: string;
    mode: Mode;
} | null;
export interface RunResult {
    protocolVersion: number;
    kind: "run";
    root: string;
    fileCount: number;
    durationMs: number;
    meta: DoctorMeta;
    findings: Finding[];
    /** What the host could actually power for this run (D20 Stage 2): the
     * identity engine's presence, so "narrowed" rendering is data. */
    capabilities?: {
        analysis: boolean;
    };
    semantic?: SemanticRunReport;
    analysisCoverage?: ProjectConsumers["coverage"];
}
export interface FixtureDiff {
    missing: ExpectedFinding[];
    unexpected: ExpectedFinding[];
}
export interface FixtureResult extends FixtureDiff {
    name: string;
    ok: boolean;
    error?: string;
    /** An honest skip (not a failure): this fixture pins the analysis-on
     * path and the engine is not installed here. */
    skipped?: string;
    /** Maintained profile coverage is checked independently of findings. */
    semantic?: {
        expected: "complete" | "narrowed";
        actual: "complete" | "narrowed" | "unobserved";
    };
}
export interface VerifyRunResult {
    protocolVersion: number;
    kind: "verify";
    meta: DoctorMeta;
    results: FixtureResult[];
}
export interface MetaResult {
    protocolVersion: number;
    kind: "meta";
    meta: DoctorMeta;
}
export type Frame = RunResult | VerifyRunResult | MetaResult;
export declare const DOCTOR_FILE_RE: RegExp;
export declare const FIXTURES_FILE_RE: RegExp;
export declare function fixturesPathFor(programPath: string): string;
export declare function isTestPath(relativePath: string): boolean;
export declare function withinDir(p: string, dir: string): boolean;
export declare function withinBase(root: string, base: string): boolean;
export declare function searchBase(mode: Mode): string;
export declare function includeTestsFor(mode: Mode): boolean;
export declare function runCommandFor(doctorPath: string, root: string, invoker?: string): string;
export declare function compareFindings(expected: ExpectedFinding[], actual: Finding[]): FixtureDiff;
export { checkAnalysisNeeds, narrowedCheckIds, recipeAnalysisNeeds } from "./recipe-definitions.js";
export declare function readKeyFor(checkKey: string, file: string, line: number, column?: number): string;
export interface JoinedFinding {
    doctorId: string;
    checkId: string;
    checkKey: string;
    description: string;
    severity: Severity;
    declaredSeverity: Severity;
    category: string;
    impact?: string;
    why?: string;
    fix?: string;
    blindSpots?: string[];
    finding: Finding;
}
export declare function resolveFinding(meta: DoctorMeta, finding: Finding): JoinedFinding;
