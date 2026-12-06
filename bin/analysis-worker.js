import { StringDecoder } from "node:string_decoder";
import { decodeLoaderArgs } from "./contract.js";
import { handleSearchLine } from "./search-host.js";
import { HOST_LIMITS } from "./host-limits.js";
// Trusted executable, never a doctor module. Source parsers and native search
// live here so a blocked operation cannot block its external supervisor.
let pending = "", bytes = 0, busy = false;
const decoder = new StringDecoder("utf8");
process.stdin.on("data", (chunk) => {
    bytes += chunk.length;
    if (busy || bytes > HOST_LIMITS.queueBytes)
        process.exit(1);
    pending += decoder.write(chunk);
    const end = pending.indexOf("\n");
    if (end < 0)
        return;
    if (end !== pending.length - 1)
        process.exit(1);
    const frame = pending.slice(0, end);
    pending = "";
    bytes = 0;
    busy = true;
    let response;
    try {
        const value = JSON.parse(frame);
        if (!value || typeof value !== "object" || !("args" in value) || !("line" in value)
            || typeof value.line !== "string" || !Array.isArray(value.args) || !value.args.every((arg) => typeof arg === "string"))
            throw new Error("invalid worker request");
        const decoded = decodeLoaderArgs(value.args);
        if (!decoded)
            throw new Error("invalid worker mode");
        response = handleSearchLine(value.line, decoded.mode);
    }
    catch (error) {
        // Errors are bounded and source-free at this final transport boundary.
        response = JSON.stringify({ error: error instanceof Error && error.message.startsWith("host resource limit exceeded:")
                ? error.message : "analysis worker failed to process request" });
    }
    process.stdout.write((response !== null && response !== void 0 ? response : "null") + "\n", () => { busy = false; });
});
process.stdin.on("end", () => process.exit(0));
process.stdout.on("error", () => process.exit(1));
