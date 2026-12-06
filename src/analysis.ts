import { callStructure } from "./call-structure.js";
import { HOST_LIMITS, HostResourceLimit, syntaxNodeCount } from "./host-limits.js";
import { DOCTOR_LIMITS } from "./doctor-limits.js";
import { createRequire } from "module";
import { AnalysisFile, AnalysisSpans, AnalysisCalls, CallInfo, CallTarget, FunctionInfo, OperandInfo, SourceRange, BindingInfo, BindingRef, SpanInfo } from "./contract.js";

// The analysis adapter: the one place that knows how to run the identity
// stack — oxc-parser (fast TS parse, a native optional dependency) plus
// @typescript-eslint/scope-manager (scope and reference resolution that
// understands JSX references and TypeScript type positions — the two
// classes eslint-scope cannot see, whose absence produced the 0.0.4
// false-positive flood). CONTEXT.md names this seam: ast-grep answers
// shapes through the search engine; this answers identities — which
// declaration a name resolves to, every place that binding is
// referenced, and the language facts (exportedness, exclusion patterns)
// doctors must not re-derive with regexes.
//
// The stack loads lazily and synchronously: oxc-parser is an
// optionalDependency, so absence is a first-class state, not a crash —
// the host reports it, checks narrow, and the report says so. If oxc
// ever ships JS semantic bindings of its own (their issue #22985), this
// module's implementation swaps; nothing above it moves.

export type { AnalysisFile, AnalysisSpans, BindingInfo, BindingRef, SpanInfo };

export interface AnalysisStatus {
  available: true;
}

export type AnalysisStatusResult = AnalysisStatus | { available: false; reason: string };

type ParseSync = typeof import("oxc-parser").parseSync;
type Analyze = typeof import("@typescript-eslint/scope-manager").analyze;

type LoadedStack =
  | { parseSync: ParseSync; analyze: Analyze; error?: undefined }
  | { error: string };

let loaded: LoadedStack | null = null;

const require_ = createRequire(import.meta.url);

export const SEMANTIC_PROVIDER_ID = "any-doctor/syntax-flow";
export const SEMANTIC_PROVIDER_VERSION = "1";

function dependencyVersion(id: string): string {
  try {
    return (require_(`${id}/package.json`) as { version: string }).version;
  } catch {
    return "unavailable";
  }
}

export function semanticProviderProvenance(): import("./contract.js").SemanticProviderProvenance {
  const state = analysisStatus();
  return {
    id: SEMANTIC_PROVIDER_ID,
    version: SEMANTIC_PROVIDER_VERSION,
    available: state.available,
    ...(!state.available ? { reason: state.reason } : {}),
    dependencies: [
      { id: "oxc-parser", version: dependencyVersion("oxc-parser") },
      { id: "@typescript-eslint/scope-manager", version: dependencyVersion("@typescript-eslint/scope-manager") },
    ],
  };
}

function loadStack(): LoadedStack {
  if (loaded !== null) return loaded;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { parseSync } = require_("oxc-parser") as { parseSync: ParseSync };
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { analyze } = require_("@typescript-eslint/scope-manager") as { analyze: Analyze };
    loaded = { parseSync, analyze };
  } catch (e) {
    loaded = { error: `the analysis engine is not installed (${e instanceof Error ? e.message : String(e)}) — npm install oxc-parser` };
  }
  return loaded;
}

export function analysisStatus(): AnalysisStatusResult {
  const stack = loadStack();
  return stack.error !== undefined ? { available: false, reason: stack.error } : { available: true };
}

export type AnalysisResult = { ok: true; file: AnalysisFile } | { ok: false; error: string };

export type CallsResult = { ok: true; file: AnalysisCalls } | { ok: false; error: string };

export type SpansResult = { ok: true; file: AnalysisSpans } | { ok: false; error: string };

// One file in, every function-like span out (D26): an AST fact answering
// what the doctors' private brace-counting copies could only approximate.
// Semicolons inside multi-line callbacks, strings containing braces, JSX —
// none of it can truncate a span that the parser already knows. Named
// declarations carry their id; arrows and anonymous expressions carry null.
// The one parse prologue: engine check, parse (with oxc's own error
// reporting when present), and the range fields eslint-scope expects.
type ParsedProgram = { ok: true; program: Node } | { ok: false; error: string };

function parseProgram(stack: LoadedStack, file: string, source: string, maxNodes: number = HOST_LIMITS.astNodes): ParsedProgram {
  if (stack.error !== undefined) return { ok: false, error: stack.error };
  try {
    if (Buffer.byteLength(source) > DOCTOR_LIMITS.fileBytes) throw new HostResourceLimit("parser source bytes");
    const lang = /\.tsx$/i.test(file) ? "tsx"
      : /\.(?:jsx?|mjs|cjs)$/i.test(file) ? "jsx"
      : /\.d\.ts$/i.test(file) ? "dts"
      : /\.(?:ts|mts|cts)$/i.test(file) ? "ts"
      : "js";
    const parsed = stack.parseSync(file, source, { sourceType: "module", lang }) as { program: unknown; errors?: { message: string }[] };
    if (parsed.errors !== undefined && parsed.errors.length > 0) {
      return { ok: false, error: `analysis failed to parse ${file}: ${parsed.errors[0].message}` };
    }
    const program = parsed.program as Node;
    syntaxNodeCount(program, maxNodes);
    addRanges(program as Record<string, unknown>);
    return { ok: true, program };
  } catch (e) {
    return { ok: false, error: `analysis failed to parse ${file}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

export function analyzeSpans(file: string, source: string): SpansResult {
  const stack = loadStack();
  if (stack.error !== undefined) return { ok: false, error: stack.error };
  const parsed = parseProgram(stack, file, source);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const program = parsed.program;

  const pos = positioner(source);
  const spans: SpanInfo[] = [];
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as Node;
    let span: SpanInfo | null = null;
    if (n.type === "FunctionDeclaration" || n.type === "TSDeclareFunction") {
      span = spanOf(n, "function", idName(n.id));
    } else if (n.type === "FunctionExpression") {
      span = spanOf(n, "function-expression", idName(n.id));
    } else if (n.type === "ArrowFunctionExpression") {
      span = spanOf(n, "arrow", null);
    } else if (n.type === "ClassDeclaration" || n.type === "ClassExpression") {
      span = spanOf(n, "class", idName(n.id));
    } else if (n.type === "MethodDefinition" || n.type === "TSAbstractMethodDefinition") {
      span = spanOf(n.value as Node, "method", propertyName(n.key));
    }
    if (span !== null) spans.push(span);
    for (const key of Object.keys(n)) {
      if (key === "range" || key === "start" || key === "end") continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const child of v) if (isNode(child)) visit(child);
      } else if (isNode(v)) visit(v);
    }
  };
  visit(program);
  return { ok: true, file: { file, spans } };

  function spanOf(n: Node, kind: SpanInfo["kind"], name: string | null): SpanInfo | null {
    if (typeof n.start !== "number" || typeof n.end !== "number") return null;
    return {
      kind,
      name,
      async: n.async === true,
      line: pos.line(n.start),
      column: pos.column(n.start),
      endLine: pos.line(n.end),
      endColumn: pos.column(n.end),
    };
  }
}

function idName(id: unknown): string | null {
  return id && typeof (id as { name?: unknown }).name === "string" ? (id as { name: string }).name : null;
}

function propertyName(key: unknown): string | null {
  const k = key as { name?: unknown; value?: unknown } | undefined;
  if (k && typeof k.name === "string") return k.name;
  if (k && typeof k.value === "string") return k.value; // computed / literal keys
  return null;
}

function isNode(v: unknown): v is Node {
  return Boolean(v) && typeof v === "object" && typeof (v as { type?: unknown }).type === "string";
}

// One file in, one identity model out: every binding (declarations,
// parameters, imports) with the span of its declaring node and every
// reference to it, read or write. Type-position identifiers never become
// references (eslint-scope only resolves value positions); TS-only
// declarations (enums, namespaces) are not modeled — declared blind-spot
// territory for checks that care.
export function analyzeBindings(file: string, source: string): AnalysisResult {
  const stack = loadStack();
  if (stack.error !== undefined) return { ok: false, error: stack.error };
  const parsed = parseProgram(stack, file, source);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const program = parsed.program;

  let scopeManager: import("@typescript-eslint/scope-manager").ScopeManager;
  try {
    scopeManager = stack.analyze(program as never, {
      sourceType: "module",
    });
  } catch (e) {
    return { ok: false, error: `analysis failed to resolve scopes in ${file}: ${e instanceof Error ? e.message : String(e)}` };
  }

  const pos = positioner(source);
  const bindings: BindingInfo[] = [];
  const global = scopeManager.globalScope;
  if (global === null) return { ok: false, error: `analysis failed to resolve scopes in ${file}` };
  // Language facts computed from the AST once, so doctors never re-derive
  // them with regexes: what is exported, and what is an intentional
  // object-rest exclusion.
  const facts = languageFacts(program as never);
  for (const scope of allScopes(global)) {
    for (const variable of scope.variables) {
      const def = variable.defs[0];
      if (def === undefined) continue; // builtins and implicit globals carry no def
      // The declaration's own extent: for variables the declarator (so a
      // binding's span contains its initializer), for parameters the
      // identifier itself (scope managers hand the whole function node for
      // params, which would swallow the body).
      const node = def.node;
      const span = def.type === "Parameter" ? def.name.range : (node?.range ?? def.name.range);
      if (span === undefined) continue;
      bindings.push({
        name: variable.name,
        kind: def.type,
        line: pos.line(span[0]),
        column: pos.column(span[0]),
        endLine: pos.line(span[1]),
        endColumn: pos.column(span[1]),
        references: variable.references
          .filter((r) => r.identifier.range !== undefined)
          .map((r) => ({
            line: pos.line(r.identifier.range![0]),
            column: pos.column(r.identifier.range![0]),
            endLine: pos.line(r.identifier.range![1]),
            endColumn: pos.column(r.identifier.range![1]),
            write: r.isWrite(),
          })),
        exported: facts.exported.has(variable.name) || undefined,
        excluded: facts.excluded.has(variable.name) || undefined,
      });
    }
  }
  return { ok: true, file: { file, bindings } };
}

// Walk the program for the two facts the scope manager does not surface:
// named-export membership (every declarator under an export statement,
// every specifier's local name, export-default function names) and the
// object-rest exclusion idiom (identifiers bound beside a ...rest —
// their unreadness is the point, not a defect).
export type Node = { type: string; range?: [number, number]; [k: string]: unknown };

function languageFacts(program: Node): { exported: Set<string>; excluded: Set<string> } {
  const exported = new Set<string>();
  const excluded = new Set<string>();
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const n = node as Node;
    if (n.type === "ExportNamedDeclaration" && n.declaration) {
      collectDeclaredNames(n.declaration as Node, exported);
    }
    if (n.type === "ExportNamedDeclaration" && Array.isArray(n.specifiers)) {
      for (const spec of n.specifiers as Node[]) {
        if (spec.local && typeof (spec.local as Node).name === "string") {
          exported.add((spec.local as { name: string }).name);
        }
      }
    }
    if (n.type === "ExportDefaultDeclaration") {
      const d = n.declaration as Node | undefined;
      if (d && typeof d.id === "object" && d.id && typeof (d.id as { name?: unknown }).name === "string") {
        exported.add((d.id as { name: string }).name);
      }
    }
    if (n.type === "ObjectPattern" && Array.isArray(n.properties)) {
      const hasRest = (n.properties as Node[]).some((p) => p.type === "RestElement");
      if (hasRest) {
        for (const p of n.properties as Node[]) {
          if (p.type === "Property" && p.value && (p.value as Node).type === "Identifier") {
            excluded.add((p.value as { name: string }).name);
          }
        }
      }
    }
    for (const key of Object.keys(n)) {
      if (key === "range" || key === "start" || key === "end" || key === "tokens" || key === "comments") continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const child of v) {
          if (child && typeof child === "object" && typeof (child as { type?: unknown }).type === "string") visit(child);
        }
      } else if (v && typeof v === "object" && typeof (v as { type?: unknown }).type === "string") {
        visit(v);
      }
    }
  };
  visit(program);
  return { exported, excluded };
}

// Every name a declaration binds: function/class ids, every declarator of
// a variable statement (multi-declarator, destructured patterns), and the
// property names of nested object/array patterns.
function collectDeclaredNames(decl: Node, into: Set<string>): void {
  if (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration" || decl.type === "TSDeclareFunction") {
    if (decl.id && typeof (decl.id as { name?: unknown }).name === "string") {
      into.add((decl.id as { name: string }).name);
    }
    return;
  }
  if (decl.type === "VariableDeclaration" && Array.isArray(decl.declarations)) {
    for (const d of decl.declarations as Node[]) {
      collectPatternNames(d.id as Node, into);
    }
  }
}

function collectPatternNames(pattern: Node, into: Set<string>): void {
  if (pattern.type === "Identifier") {
    into.add(pattern.name as string);
    return;
  }
  if ((pattern.type === "ObjectPattern" || pattern.type === "ArrayPattern") && Array.isArray(pattern.properties ?? pattern.elements)) {
    const items = (pattern.properties ?? pattern.elements) as Node[];
    for (const item of items) {
      if (!item) continue;
      if (item.type === "Property") collectPatternNames(item.value as Node, into);
      else if (item.type === "RestElement") collectPatternNames(item.argument as Node, into);
      else collectPatternNames(item, into);
    }
  }
  if (pattern.type === "AssignmentPattern") collectPatternNames(pattern.left as Node, into);
}

// eslint-scope expects `range: [start, end]` on nodes; oxc emits start/end.
function addRanges(node: unknown): void {
  if (!node || typeof node !== "object") return;
  const n = node as { start?: number; end?: number; range?: [number, number]; [k: string]: unknown };
  if (typeof n.start === "number" && typeof n.end === "number") n.range = [n.start, n.end];
  if (["ClassDeclaration", "ClassExpression", "MethodDefinition", "PropertyDefinition", "AccessorProperty"].includes(String(n.type)) && n.decorators === undefined) n.decorators = [];
  if (["ClassDeclaration", "ClassExpression"].includes(String(n.type)) && n.implements === undefined) n.implements = [];
  // OXC omits parameter decorators in JS; the TS scope adapter expects an array.
  if (Array.isArray(n.params)) for (const param of n.params) {
    if (isNode(param) && param.decorators === undefined) param.decorators = [];
  }
  for (const key of Object.keys(n)) {
    if (key === "range" || key === "start" || key === "end") continue;
    const v = n[key];
    if (Array.isArray(v)) {
      for (const child of v) addRanges(child);
    } else if (v && typeof v === "object" && typeof (v as { type?: unknown }).type === "string") {
      addRanges(v);
    }
  }
}

type AnyRef = { identifier: { range?: [number, number] }; isWrite(): boolean };
type AnyVariable = { name: string; defs: { type: string; node: { range?: [number, number] } | null; name: { range?: [number, number] } }[]; references: AnyRef[] };
type AnyScope = { childScopes: AnyScope[]; variables: AnyVariable[] };
function allScopes(scope: AnyScope, out: AnyScope[] = []): AnyScope[] {
  out.push(scope);
  for (const child of scope.childScopes) allScopes(child, out);
  return out;
}

// Byte offset → ctx position conventions, one index per file.
function positioner(source: string): { line: (offset: number) => number; column: (offset: number) => number } {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return {
    line: (offset) => lowerBound(starts, offset) + 1,
    column: (offset) => offset - starts[lowerBound(starts, offset)],
  };
}

function lowerBound(sorted: number[], value: number): number {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sorted[mid] <= value) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// Call relationships and receiver identities are language facts. The doctor
// decides which imported factory and methods belong to its framework.
export function analyzeCalls(file: string, source: string): CallsResult {
  const stack = loadStack();
  if (stack.error !== undefined) return { ok: false, error: stack.error };
  const parsed = parseProgram(stack, file, source);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const program = parsed.program;
  try {
    const manager = stack.analyze(program as never, { sourceType: "module" });
    const positions = positioner(source);
    const parents = new Map<Node, Node>();
    const nodes: Node[] = [];
    const walk = (n: Node, parent?: Node): void => {
      if (parent) parents.set(n, parent);
      nodes.push(n);
      for (const [key, value] of Object.entries(n)) {
        if (key === "comments" || key === "tokens") continue;
        if (isNode(value)) walk(value, n);
        else if (Array.isArray(value)) for (const item of value) if (isNode(item)) walk(item, n);
      }
    };
    walk(program);
    const identities = new Map<Node, { binding: number; source?: string; importedName?: string; written: boolean }>();
    for (const scope of manager.scopes) for (const variable of scope.variables) {
      const def = variable.defs[0];
      if (!def || !def.name.range) continue;
      const info: { binding: number; source?: string; importedName?: string; written: boolean } = {
        binding: def.name.range[0], written: variable.references.some(r => r.isWrite() && !r.init),
      };
      if (def.type === "ImportBinding" && def.parent.type === "ImportDeclaration") {
        info.source = String(def.parent.source.value);
        const spec = def.node as unknown as Node;
        info.importedName = spec.type === "ImportNamespaceSpecifier" ? "*"
          : spec.type === "ImportDefaultSpecifier" ? "default" : propertyName(spec.imported) ?? undefined;
      }
      identities.set(def.name as unknown as Node, info);
      for (const ref of variable.references) identities.set(ref.identifier as unknown as Node, info);
    }
    const range = (n: Node): SourceRange => {
      const [start, end] = n.range!;
      return { start, end, line: positions.line(start), column: positions.column(start), endLine: positions.line(end), endColumn: positions.column(end) };
    };
    const unwrap = (n: Node): Node => {
      while (TRANSPARENT_EXPRESSIONS.has(n.type) && isNode(n.expression)) n = n.expression;
      return n;
    };
    const outer = (n: Node): Node => {
      let p = parents.get(n);
      while (p && TRANSPARENT_EXPRESSIONS.has(p.type)) { n = p; p = parents.get(n); }
      return n;
    };
    const target = (expr: Node): CallTarget => {
      let n = unwrap(expr);
      const members: string[] = [];
      while ((n.type === "MemberExpression" || n.type === "JSXMemberExpression") && (!n.computed || unwrap(n.property as Node).type === "Literal") && isNode(n.object) && isNode(n.property)) {
        const name = n.computed ? propertyName(unwrap(n.property as Node)) : idName(n.property);
        if (!name) break;
        members.unshift(name); n = unwrap(n.object);
      }
      if (n.type === "MetaProperty") {
        return { root: `${idName(n.meta as Node)}.${idName(n.property as Node)}`, members, binding: null };
      }
      if (n.type !== "Identifier" && n.type !== "JSXIdentifier") return { root: null, members, binding: null };
      const identity = identities.get(n);
      return { root: idName(n), members, binding: identity?.binding ?? null,
        ...(identity?.written ? { reassigned: true } : {}),
        ...(identity?.source && !identity.written ? { source: identity.source, importedName: identity.importedName } : {}) };
    };
    const functionStart = (n: Node): number | null => {
      let p = parents.get(n);
      while (p) {
        if (FUNCTION_EXPRESSIONS.has(p.type)) return p.range![0];
        p = parents.get(p);
      }
      return null;
    };
    const functions: FunctionInfo[] = [];
    const calls: CallInfo[] = [];
    const differences: AnalysisCalls["differences"] = [];
    const operand = (n: Node): OperandInfo => {
      n = unwrap(n);
      if (n.type === "CallExpression") return { call: n.range![0] };
      const identity = identities.get(n);
      return identity && !identity.written ? { binding: identity.binding } : {};
    };
    for (const n of nodes) {
      if (FUNCTION_EXPRESSIONS.has(n.type)) {
        const f: FunctionInfo = { ...range(n), parameters: (n.params as Node[]).map(p => identities.get(p)?.binding ?? null) };
        let child = outer(n), parent = parents.get(child), property: string | null = null;
        if (parent?.type === "Property" && parent.value === child && !parent.computed) {
          property = propertyName(parent.key);
          child = parents.get(parent)!; parent = parents.get(child);
        }
        if (parent?.type === "CallExpression" && Array.isArray(parent.arguments)) {
          const argument = parent.arguments.indexOf(child);
          if (argument >= 0) f.registration = { target: target(parent.callee as Node), property, argument };
        }
        functions.push(f);
      }
      if (n.type === "CallExpression") {
        const child = outer(n), parent = parents.get(child);
        const usage: CallInfo["usage"] = parent?.type === "ExpressionStatement" ? "discarded"
          : parent?.type === "AwaitExpression" ? "awaited"
          : parent?.type === "ReturnStatement" || (parent?.type === "ArrowFunctionExpression" && parent.body === child) ? "returned"
          : parent?.type === "VariableDeclarator" || parent?.type === "AssignmentExpression" ? "stored"
          : parent?.type === "CallExpression" && (parent.arguments as Node[]).includes(child) ? "passed" : "unknown";
        const call: CallInfo = { ...range(n), target: target(n.callee as Node), usage, functionStart: functionStart(n), arguments: (n.arguments as Node[]).map(range) };
        if (parent?.type === "VariableDeclarator" && parent.init === child && parents.get(parent)?.kind === "const") {
          const id = identities.get(parent.id as Node);
          if (id && !id.written) call.resultBinding = id.binding;
        }
        const callee = unwrap(n.callee as Node);
        if (callee.type === "MemberExpression" && isNode(callee.object)) {
          if (isNode(callee.property)) call.memberRange = range(callee.property);
          const receiver = unwrap(callee.object);
          if (receiver.type === "CallExpression") call.receiverCall = receiver.range![1];
        }
        calls.push(call);
      }
      if (n.type === "BinaryExpression" && n.operator === "-") differences.push({
        ...range(n), functionStart: functionStart(n), left: operand(n.left as Node), right: operand(n.right as Node),
      });
    }
    const structure = callStructure(nodes, parents, target, range, unwrap, functionStart);
    const receiverValues = new Map(structure.flow?.values
      .filter(value => value.kind === "call" && value.receiver !== undefined)
      .map(value => [value.end, value.receiver]));
    for (const call of calls) {
      const receiverValue = receiverValues.get(call.end);
      if (receiverValue !== undefined) call.receiverValue = receiverValue;
    }
    return { ok: true, file: { file, calls, functions, differences, structure } };
  } catch (e) {
    return { ok: false, error: `analysis failed for ${file}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

const FUNCTION_EXPRESSIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const TRANSPARENT_EXPRESSIONS = new Set(["TSAsExpression", "TSTypeAssertion", "TSNonNullExpression", "TSSatisfiesExpression", "ChainExpression", "ParenthesizedExpression"]);

/** Host-only AST/scope seam. Doctors receive bounded derived facts, never ASTs. */
export function analyzeSyntax(file: string, source: string, maxNodes: number = HOST_LIMITS.astNodes) {
  const stack = loadStack();
  const parsed = parseProgram(stack, file, source, maxNodes);
  if (!parsed.ok) throw new Error(parsed.error);
  if (stack.error !== undefined) throw new Error(stack.error);
  try {
    return { program: parsed.program, scopes: stack.analyze(parsed.program as never, { sourceType: "module" }) };
  } catch (e) { throw new Error(`analysis failed to resolve scopes in ${file}: ${String(e)}`); }
}
