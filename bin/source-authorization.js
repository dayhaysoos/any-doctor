import { findingProblems } from "./contract.js";
import { isSourceExtension, SOURCE_EXTENSIONS } from "./file-scope.js";
import { RECIPE_DEFINITIONS } from "./recipe-definitions.js";
const ACCESS = {
    files: { list: "listed-files", inventory: "inventory", read: "source-file", readMasked: "source-file" },
    search: { pattern: "matches", rule: "matches", rules: "matches" },
    analysis: {
        bindings: "source-file", spans: "source-file", calls: "source-file",
        identity: "source-file", callIdentity: "source-file", callIdentityBatch: "source-file-batch",
        valueAtPath: "source-file", valueDisposition: "source-file", resourceLifetime: "source-file",
        optionPresence: "source-file", consumers: "source-file", structures: "source-file",
    },
    report: { finding: "finding", narrowing: "narrowing" },
};
// Recipes are registered, not listed: each evaluates one expression in one file.
const RECIPE_ACCESS = { batch: "source-file-batch" };
for (const definition of Object.values(RECIPE_DEFINITIONS))
    RECIPE_ACCESS[definition.method] = "source-file";
const GROUPS = { ...ACCESS, recipes: RECIPE_ACCESS };
const REFUSAL = "QuickJS: file outside source inventory";
export function authorizeSdk(ctx) {
    var _a, _b;
    const allowed = new Set(ctx.files.inventory().files.map(entry => entry.file));
    const requireFile = (file) => {
        if (typeof file !== "string" || !allowed.has(file))
            throw new Error(REFUSAL);
    };
    const recordFile = (record) => record !== null && typeof record === "object" ? record.file : undefined;
    const guard = (access, call) => {
        switch (access) {
            case "source-file":
            case "source-file-batch":
                return args => { requireFile(args[0]); return call(args); };
            case "finding":
                return args => {
                    requireFile(recordFile(args[0]));
                    const problems = findingProblems(args[0]);
                    if (problems.length)
                        throw new Error(`invalid finding: ${problems.join("; ")}`);
                    return call(args);
                };
            case "narrowing":
                return args => { requireFile(recordFile(args[0])); return call(args); };
            case "listed-files":
                return args => {
                    const extensions = args[0];
                    if (extensions !== undefined && extensions !== null) {
                        if (!Array.isArray(extensions) || !extensions.every(isSourceExtension)) {
                            throw new Error(`QuickJS: extension outside source inventory — allowed: ${SOURCE_EXTENSIONS.join(", ")}`);
                        }
                    }
                    const files = call(args);
                    if (!Array.isArray(files))
                        throw new Error("QuickJS: invalid SDK result");
                    return files.filter(file => allowed.has(file));
                };
            case "matches":
                return args => {
                    const matches = call(args);
                    if (!Array.isArray(matches))
                        throw new Error("QuickJS: invalid SDK result");
                    // The engine walks the directory itself; only inventory files may answer.
                    return matches.filter(match => allowed.has(recordFile(match)));
                };
            case "inventory":
                return call;
        }
    };
    const operations = new Map();
    const groups = {};
    for (const [group, names] of Object.entries(GROUPS)) {
        const object = (_a = Object.getOwnPropertyDescriptor(ctx, group)) === null || _a === void 0 ? void 0 : _a.value;
        groups[group] = Object.keys(names);
        for (const [name, access] of Object.entries(names)) {
            // Own data properties only: no getters, no inherited members.
            const method = object !== null && typeof object === "object"
                ? (_b = Object.getOwnPropertyDescriptor(object, name)) === null || _b === void 0 ? void 0 : _b.value : undefined;
            if (typeof method !== "function")
                throw new Error(`QuickJS: missing SDK operation ${group}.${name}`);
            operations.set(`${group}.${name}`, {
                batch: access === "source-file-batch",
                invoke: guard(access, args => method.apply(object, args)),
            });
        }
    }
    // Availability is a property, not a method; it names no file.
    operations.set("analysis.available", { batch: false, invoke: () => ctx.analysis.available });
    return {
        groups,
        operation: name => operations.get(name),
        scopeOf: args => (typeof args[0] === "string" && allowed.has(args[0]) ? args[0] : ""),
    };
}
