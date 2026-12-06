export declare const HOST_LIMITS: Readonly<{
    heapMiB: 1024;
    operationMs: 30000;
    queueBytes: number;
    queueCount: 8;
    projectSourceBytes: number;
    inventoryEntries: 100000;
    inventoryBytes: number;
    directoryEntries: 500000;
    astNodes: 250000;
    projectWorkNodes: 8000000;
    graphEntries: 500000;
    modelCacheBytes: number;
    sdkModelCacheBytes: number;
    sourceCacheBytes: number;
    cacheEntries: 128;
    directoryDepth: 128;
    dataVisits: 2000000;
    dataDepth: 128;
    astDepth: 256;
}>;
export declare const LIMIT_PHRASE = "limit exceeded";
export declare class HostResourceLimit extends Error {
    constructor(resource: string);
}
/** A guest or host limit was exceeded: the work is incomplete and must fail, never read as "unknown". */
export declare function isLimitFailure(failure: unknown): boolean;
/** A host limit specifically, as an error or as its message after crossing a process. */
export declare function isHostLimitFailure(failure: unknown): boolean;
export declare function measureData(value: unknown, maxBytes: number, retention?: boolean): number;
export declare function boundedJson(value: unknown, maxBytes: number): string;
export declare function syntaxNodeCount(value: unknown, maxNodes?: number): number;
export declare class BoundedCache<T> {
    private readonly maxBytes;
    private readonly maxEntries;
    private readonly entries;
    private used;
    constructor(maxBytes: number, maxEntries?: 128);
    get size(): number;
    get accountedBytes(): number;
    get(key: string): T | undefined;
    set(key: string, value: T): void;
    delete(key: string): void;
    clear(): void;
}
