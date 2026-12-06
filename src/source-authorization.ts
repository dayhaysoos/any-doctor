import { findingProblems } from "./contract.js";
import type { DoctorCtx } from "./contract.js";
import { isSourceExtension, SOURCE_EXTENSIONS } from "./file-scope.js";
import { RECIPE_DEFINITIONS } from "./recipe-definitions.js";

// Source authorization: the one answer to "which files may this doctor see".
// A doctor may name, read, search, analyze and report on source inventory
// entries only. Every SDK operation a guest can call declares below how it
// touches files; there is no default, so an operation added to DoctorCtx does
// not compile until its access is stated here.
//
// This module holds no QuickJS and no transport. The bridge asks it for the
// operations a guest may call and invokes them; request/response budgets and
// deadlines stay with the bridge.

type FileAccess =
  // The first argument names one file; it must be a source inventory entry.
  | "source-file"
  // The same, and the second argument is a bounded list of questions.
  | "source-file-batch"
  // Answers file names. Extensions asked for must be source extensions, and
  // only source inventory entries are returned.
  | "listed-files"
  // Answers the source inventory itself.
  | "inventory"
  // Answers engine matches; only matches inside source inventory entries return.
  | "matches"
  // The first argument is a record whose `file` must be a source inventory entry.
  | "finding"
  | "narrowing";

type Operations<T> = { [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]: FileAccess };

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
} satisfies { [G in "files" | "search" | "analysis" | "report"]: Operations<DoctorCtx[G]> };

// Recipes are registered, not listed: each evaluates one expression in one file.
const RECIPE_ACCESS: Record<string, FileAccess> = { batch: "source-file-batch" };
for (const definition of Object.values(RECIPE_DEFINITIONS)) RECIPE_ACCESS[definition.method] = "source-file";

const GROUPS: Record<string, Record<string, FileAccess>> = { ...ACCESS, recipes: RECIPE_ACCESS };

export interface AuthorizedOperation {
  /** The second argument is a list whose length the caller must bound and charge. */
  readonly batch: boolean;
  invoke(args: unknown[]): unknown;
}

export interface AuthorizedSdk {
  /** Operation names by ctx group, for building the guest's ctx object. */
  readonly groups: Readonly<Record<string, readonly string[]>>;
  /** A guest-callable operation by "group.name"; undefined when there is none. */
  operation(name: string): AuthorizedOperation | undefined;
  /** The source file a call's work is charged to, or "" when it names none. */
  scopeOf(args: unknown[]): string;
}

const REFUSAL = "QuickJS: file outside source inventory";

export function authorizeSdk(ctx: DoctorCtx): AuthorizedSdk {
  const allowed = new Set(ctx.files.inventory().files.map(entry => entry.file));
  const requireFile = (file: unknown): void => {
    if (typeof file !== "string" || !allowed.has(file)) throw new Error(REFUSAL);
  };
  const recordFile = (record: unknown): unknown =>
    record !== null && typeof record === "object" ? (record as { file?: unknown }).file : undefined;

  const guard = (access: FileAccess, call: (args: unknown[]) => unknown): ((args: unknown[]) => unknown) => {
    switch (access) {
      case "source-file":
      case "source-file-batch":
        return args => { requireFile(args[0]); return call(args); };
      case "finding":
        return args => {
          requireFile(recordFile(args[0]));
          const problems = findingProblems(args[0]);
          if (problems.length) throw new Error(`invalid finding: ${problems.join("; ")}`);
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
          const files: unknown = call(args);
          if (!Array.isArray(files)) throw new Error("QuickJS: invalid SDK result");
          return files.filter(file => allowed.has(file));
        };
      case "matches":
        return args => {
          const matches: unknown = call(args);
          if (!Array.isArray(matches)) throw new Error("QuickJS: invalid SDK result");
          // The engine walks the directory itself; only inventory files may answer.
          return matches.filter(match => allowed.has(recordFile(match) as string));
        };
      case "inventory":
        return call;
    }
  };

  const operations = new Map<string, AuthorizedOperation>();
  const groups: Record<string, string[]> = {};
  for (const [group, names] of Object.entries(GROUPS)) {
    const object: unknown = Object.getOwnPropertyDescriptor(ctx, group)?.value;
    groups[group] = Object.keys(names);
    for (const [name, access] of Object.entries(names)) {
      // Own data properties only: no getters, no inherited members.
      const method: unknown = object !== null && typeof object === "object"
        ? Object.getOwnPropertyDescriptor(object, name)?.value : undefined;
      if (typeof method !== "function") throw new Error(`QuickJS: missing SDK operation ${group}.${name}`);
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
