import * as fs from "node:fs";
import * as path from "node:path";
import { DEFAULT_EXTS, isTestPath, withinDir } from "./contract.js";
import { DOCTOR_LIMITS, readBoundedFile } from "./doctor-limits.js";
import { HOST_LIMITS, HostResourceLimit } from "./host-limits.js";

export type FileRole = "authored" | "test" | "generated";
export interface FileInventory {
  files: { file: string; role: FileRole }[];
  exclusions: string[];
}
export interface AnalysisConfig {
  exclude: string[];
  generated: string[];
  entryPoints: string[];
}

// The source inventory's extensions: the files a doctor may read, search,
// analyze and report on. One list; the SDK's inventory, project analysis and
// source authorization all take it from here.
// Source inventory entries, match files and module identities are relative
// paths with forward slashes on every platform. path.relative answers with
// the platform separator, so every relative path that becomes an identity is
// made here.
export function relativePath(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join("/");
}

export const SOURCE_EXTENSIONS: readonly string[] = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cts", ".cjs"];
const dotted = (extension: string): string => (extension.startsWith(".") ? extension : "." + extension);
export function isSourceExtension(extension: unknown): boolean {
  return typeof extension === "string" && SOURCE_EXTENSIONS.includes(dotted(extension));
}

// Diagnostic scope (D18): generated modules are never diagnostic targets and
// test modules are only on request. File listing and search apply this one rule.
export function inDiagnosticScope(role: FileRole, includeTests: boolean): boolean {
  return role !== "generated" && (includeTests || role !== "test");
}

export function matchesPath(file: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\//g, "\u0000")
    .replace(/\*\*/g, "\u0001")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, "(?:.*/)?")
    .replace(/\u0001/g, ".*");
  return new RegExp(`^(?:${escaped})(?:/.*)?$`).test(file);
}
export function readAnalysisConfig(root: string): AnalysisConfig {
  const file = path.join(root, "any-doctor.analysis.json");
  const empty = { exclude: [], generated: [], entryPoints: [] };
  if (!fs.existsSync(file)) return empty;
  if (fs.lstatSync(file).isSymbolicLink()) {
    throw new Error("analysis configuration must not be a symlink");
  }
  if (!withinDir(fs.realpathSync(file), fs.realpathSync(root)))
    throw new Error("analysis configuration escapes root");
  let value: unknown;
  try {
    value = JSON.parse(readBoundedFile(file, DOCTOR_LIMITS.requestBytes));
  } catch (error) {
    // JSON's native error can quote file contents, including a credential if a
    // config alias or a malformed config points at sensitive material.
    if (error instanceof SyntaxError) throw new Error("invalid any-doctor.analysis.json: malformed JSON");
    throw error;
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid any-doctor.analysis.json");
  for (const [key, items] of Object.entries(value)) {
    if (
      !Object.hasOwn(empty, key) ||
      !Array.isArray(items) ||
      !items.every(
        (x) =>
          typeof x === "string" &&
          !path.isAbsolute(x) &&
          !x.split("/").includes(".."),
      )
    ) {
      throw new Error(`invalid analysis configuration field: ${key}`);
    }
  }
  return { ...empty, ...value };
}
export function fileRole(file: string, config: AnalysisConfig): FileRole {
  if (
    /(^|\/)(dist|build|__generated__|_generated|generated)\/|\.(gen|generated)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$/.test(
      file,
    ) ||
    config.generated.some((p) => matchesPath(file, p))
  )
    return "generated";
  return isTestPath(file) ? "test" : "authored";
}
export function inventory(
  root: string,
  exts: readonly string[] = DEFAULT_EXTS,
  config = readAnalysisConfig(root),
): FileInventory {
  const files: FileInventory["files"] = [];
  const exclusions = new Set<string>([
    "node_modules/**",
    ".*/**",
    ...config.exclude,
  ]);
  const extensions = new Set(
    exts.map(dotted),
  );
  let visited = 0;
  let inventoryBytes = 0;
  const reservePath = (rel: string) => {
    inventoryBytes += 96 + rel.length * 2;
    if (inventoryBytes > HOST_LIMITS.inventoryBytes) throw new HostResourceLimit("inventory path bytes");
  };
  const walk = (dir: string, depth = 0): void => {
    if (depth > HOST_LIMITS.directoryDepth) throw new HostResourceLimit("directory depth");
    const handle = fs.opendirSync(dir);
    try { for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) {
      if (++visited > HOST_LIMITS.directoryEntries) throw new HostResourceLimit("directory entries");
      const abs = path.join(dir, entry.name),
        rel = relativePath(root, abs);
      if (
        entry.name === "node_modules" ||
        entry.name.startsWith(".") ||
        config.exclude.some((p) => matchesPath(rel, p))
      )
        continue;
      // A Windows directory junction is a link out of the tree like any
      // symlink, but the directory listing of Node 20 reports it as a plain
      // directory. lstat reports it as a link on every supported runtime, so
      // a directory is confirmed with it before the walk descends.
      if (entry.isSymbolicLink() || entry.isDirectory() && fs.lstatSync(abs).isSymbolicLink()) {
        reservePath(rel);
        exclusions.add(rel + " (symlink)");
        continue;
      }
      if (entry.isDirectory()) walk(abs, depth + 1);
      else if (entry.isFile() && extensions.has(path.extname(rel))) {
        if (files.length >= HOST_LIMITS.inventoryEntries) throw new HostResourceLimit("inventory entries");
        reservePath(rel);
        files.push({ file: rel, role: fileRole(rel, config) });
      }
    } } finally { handle.closeSync(); }
  };
  walk(root);
  return {
    files: files.sort((a, b) => a.file.localeCompare(b.file)),
    exclusions: [...exclusions],
  };
}
