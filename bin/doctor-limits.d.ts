export declare const DOCTOR_LIMITS: Readonly<{
    evaluationMs: 30000;
    batchItems: 128;
    scanCalls: 1000000;
    scanRequestBytes: number;
    scanResponseBytes: number;
    wasmBytes: number;
    sourceBytes: number;
    fileBytes: number;
    metadataBytes: number;
    fixtureBytes: number;
    fixtureCount: 1000;
    requestBytes: number;
    requestTotalBytes: number;
    responseBytes: number;
    responseTotalBytes: number;
    reportBytes: number;
    reportCount: 10000;
    stdoutBytes: number;
    stderrBytes: number;
    diagnosticBytes: number;
}>;
export declare function quickjsEnvironment(parent?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export declare function readBoundedFile(file: string, maxBytes: number): string;
export declare class DoctorWorkBudget {
    private calls;
    private requests;
    private responses;
    private readonly files;
    private failure;
    charge(file: string, requests: number, responses: number, calls: number): void;
}
