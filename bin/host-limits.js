// Trusted host policy. These are admission/accounting limits, not an RSS cap.
const MiB = 1024 * 1024;
export const HOST_LIMITS = Object.freeze({
    heapMiB: 1024,
    operationMs: 30000,
    queueBytes: 4 * MiB,
    queueCount: 8,
    projectSourceBytes: 64 * MiB,
    inventoryEntries: 100000,
    inventoryBytes: 16 * MiB,
    directoryEntries: 500000,
    astNodes: 250000,
    projectWorkNodes: 8000000, // Two passes; only one file AST retained per pass.
    graphEntries: 500000,
    modelCacheBytes: 48 * MiB,
    sdkModelCacheBytes: 24 * MiB,
    sourceCacheBytes: 8 * MiB,
    cacheEntries: 128,
    directoryDepth: 128,
    dataVisits: 2000000,
    dataDepth: 128,
    astDepth: 256,
});
// Limit failures cross up to three process boundaries as message text, so the
// wording is their wire format. The limit classes write it (HostResourceLimit
// here, DoctorLimit in doctor-limits.ts) and the two functions below are its
// only readers: no other module matches on limit wording.
export const LIMIT_PHRASE = "limit exceeded";
const HOST_LIMIT_PREFIX = `host resource ${LIMIT_PHRASE}:`;
export class HostResourceLimit extends Error {
    constructor(resource) { super(`${HOST_LIMIT_PREFIX} ${resource}`); }
}
const failureText = (failure) => failure instanceof Error ? failure.message : typeof failure === "string" ? failure : "";
/** A guest or host limit was exceeded: the work is incomplete and must fail, never read as "unknown". */
export function isLimitFailure(failure) {
    return failureText(failure).includes(LIMIT_PHRASE);
}
/** A host limit specifically, as an error or as its message after crossing a process. */
export function isHostLimitFailure(failure) {
    return failureText(failure).includes(HOST_LIMIT_PREFIX);
}
// Preflight plain host data without allocating its JSON representation. Conservative
// UTF-8/escaping accounting also handles lone surrogates. Retention is an estimate
// (including per-slot overhead), never a promise about the V8 heap's exact size.
export function measureData(value, maxBytes, retention = true) {
    let bytes = 0, visits = 0;
    const ancestors = new Set();
    const charge = (n) => { bytes += n; if (bytes > maxBytes)
        throw new HostResourceLimit("data bytes"); };
    const string = (s) => {
        charge(2 + Buffer.byteLength(s));
        for (let i = 0; i < s.length; i++) {
            const n = s.charCodeAt(i);
            if (n < 32)
                charge(5);
            else if (n === 34 || n === 92)
                charge(1);
            else if (n >= 0xd800 && n <= 0xdfff)
                charge(3);
        }
    };
    const visit = (v, depth) => {
        if (++visits > HOST_LIMITS.dataVisits || depth > HOST_LIMITS.dataDepth)
            throw new HostResourceLimit("data complexity");
        charge(retention ? 32 : 24); // Covers the longest numeric JSON representation.
        if (typeof v === "string") {
            string(v);
            return;
        }
        if (v === null || v === undefined || typeof v === "boolean" || typeof v === "number")
            return;
        if (typeof v !== "object" || ancestors.has(v))
            throw new HostResourceLimit("non-JSON data");
        ancestors.add(v);
        if (Array.isArray(v)) {
            for (const item of v)
                visit(item, depth + 1);
        }
        else {
            for (const key in v) {
                if (!Object.hasOwn(v, key))
                    continue;
                string(key);
                const descriptor = Object.getOwnPropertyDescriptor(v, key);
                if (!descriptor || !('value' in descriptor))
                    throw new HostResourceLimit("data accessor");
                visit(descriptor.value, depth + 1);
            }
        }
        ancestors.delete(v);
    };
    visit(value, 0);
    return bytes;
}
export function boundedJson(value, maxBytes) {
    measureData(value, maxBytes, false);
    const text = JSON.stringify(value);
    if (text === undefined)
        throw new HostResourceLimit("non-JSON response");
    return text;
}
// Source bytes are checked before native parsing. This second admission check
// runs before scope/model expansion; it cannot bound the native parser's own
// allocation, which remains in the externally supervised process.
export function syntaxNodeCount(value, maxNodes = HOST_LIMITS.astNodes) {
    let count = 0;
    const visit = (node, depth) => {
        if (!node || typeof node !== "object")
            return;
        if (depth > HOST_LIMITS.astDepth)
            throw new HostResourceLimit("AST depth");
        if ("type" in node && typeof node.type === "string" && ++count > maxNodes)
            throw new HostResourceLimit("AST nodes");
        for (const key in node) {
            if (!Object.hasOwn(node, key) || key === "range" || key === "loc")
                continue;
            const descriptor = Object.getOwnPropertyDescriptor(node, key);
            if (!descriptor || !("value" in descriptor))
                continue;
            const child = descriptor.value;
            if (Array.isArray(child)) {
                for (const item of child)
                    visit(item, depth + 1);
            }
            else if (child && typeof child === "object" && "type" in child)
                visit(child, depth + 1);
        }
    };
    visit(value, 0);
    return count;
}
// Synchronous, byte-weighted cache for synchronous parser/SDK APIs. Effect Cache
// has entry capacity, not weighted byte admission; it cannot enforce this policy.
// Cache entries are immutable by convention; oversized values are not retained.
export class BoundedCache {
    constructor(maxBytes, maxEntries = HOST_LIMITS.cacheEntries) {
        this.maxBytes = maxBytes;
        this.maxEntries = maxEntries;
        this.entries = new Map();
        this.used = 0;
    }
    get size() { return this.entries.size; }
    get accountedBytes() { return this.used; }
    get(key) {
        const entry = this.entries.get(key);
        if (!entry)
            return undefined;
        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry.value;
    }
    set(key, value) {
        this.delete(key);
        let weight;
        try {
            weight = measureData(value, this.maxBytes) + key.length * 2 + 64;
        }
        catch (error) {
            if (error instanceof HostResourceLimit)
                return;
            throw error;
        }
        if (weight > this.maxBytes)
            return;
        while (this.used + weight > this.maxBytes || this.size >= this.maxEntries) {
            const oldest = this.entries.keys().next();
            if (oldest.done)
                break;
            this.delete(oldest.value);
        }
        this.entries.set(key, { value, weight });
        this.used += weight;
    }
    delete(key) {
        const old = this.entries.get(key);
        if (old)
            this.used -= old.weight;
        this.entries.delete(key);
    }
    clear() { this.entries.clear(); this.used = 0; }
}
