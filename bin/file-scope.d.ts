export type FileRole = "authored" | "test" | "generated";
export interface FileInventory {
    files: {
        file: string;
        role: FileRole;
    }[];
    exclusions: string[];
}
export interface AnalysisConfig {
    exclude: string[];
    generated: string[];
    entryPoints: string[];
}
export declare function relativePath(from: string, to: string): string;
export declare const SOURCE_EXTENSIONS: readonly string[];
export declare function isSourceExtension(extension: unknown): boolean;
export declare function inDiagnosticScope(role: FileRole, includeTests: boolean): boolean;
export declare function matchesPath(file: string, pattern: string): boolean;
export declare function readAnalysisConfig(root: string): AnalysisConfig;
export declare function fileRole(file: string, config: AnalysisConfig): FileRole;
export declare function inventory(root: string, exts?: readonly string[], config?: AnalysisConfig): FileInventory;
