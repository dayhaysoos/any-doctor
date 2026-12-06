import type { Match, NamedRuleQuery, RuleQuery } from "./contract.js";
export declare function pickNativeBinary(candidates: string[]): string | null;
export declare function resolveAstGrepBinary(): string | null;
export type EngineQuery = {
    op: "pattern";
    pattern: string;
} | {
    op: "rule";
    rule: RuleQuery;
} | {
    op: "rules";
    rules: NamedRuleQuery[];
};
export type EngineResult = {
    ok: true;
    matches: Match[];
} | {
    ok: false;
    error: string;
};
export declare function isBufferOverflow(r: {
    error?: unknown;
}): boolean;
export declare function runEngine(query: EngineQuery, language: string, root: string): EngineResult;
