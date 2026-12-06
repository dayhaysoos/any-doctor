import { type Mode } from "./contract.js";
export declare class AnalysisSupervisor {
    private readonly operationMs;
    private child?;
    private active?;
    private readonly queue;
    private queuedBytes;
    private timer?;
    private closing;
    private stopping?;
    private closed?;
    private killing?;
    constructor(operationMs?: number);
    get pid(): number | undefined;
    request(line: string, mode: Mode, signal?: AbortSignal): Promise<string | null>;
    private finish;
    private start;
    private pump;
    private fail;
    close(): Promise<void>;
}
export declare function acquireAnalysis(): {
    supervisor: AnalysisSupervisor;
    release: () => Promise<void>;
};
