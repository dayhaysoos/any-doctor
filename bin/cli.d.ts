#!/usr/bin/env node
import { SpinnerHandle } from "./spinner.js";
export declare function runSpinner(label: string, total: number): SpinnerHandle | null;
export declare function plantSkill(scopeDir: string, skill: string): "planted" | "refreshed" | "left-user-copy";
export declare const SUPPORTED_NODE = "20.19 or newer in the 20 line, 22.13 or newer in the 22 line, or 24 and newer";
export declare function supportedNode(version: string): boolean;
export declare function main(argv?: string[]): Promise<number>;
