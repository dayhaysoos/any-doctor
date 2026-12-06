import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";
import { type Mode, modeArgs } from "./contract.js";
import { CHILD_CWD, DOCTOR_LIMITS, quickjsEnvironment } from "./doctor-limits.js";
import { HOST_LIMITS, HostResourceLimit } from "./host-limits.js";

interface Job {
  frame: string;
  bytes: number;
  resolve: (value: string | null) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  abort: () => void;
}

// Node stream/process adapter. One active request per process, a bounded queue,
// and no guest-selected executable. The runner owns leases and cancellation.
export class AnalysisSupervisor {
  private child?: ChildProcessWithoutNullStreams;
  private active?: Job;
  private readonly queue: Job[] = [];
  private queuedBytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private closing = false;
  private stopping?: Promise<void>;
  private closed?: Promise<void>;
  private killing?: Promise<void>;
  constructor(private readonly operationMs: number = HOST_LIMITS.operationMs) {}

  get pid(): number | undefined { return this.child?.pid; }

  request(line: string, mode: Mode, signal?: AbortSignal): Promise<string | null> {
    if (this.closing || signal?.aborted) return Promise.reject(new Error("analysis cancelled"));
    // Serialize only the already bounded request and trusted runner mode.
    if (Buffer.byteLength(line) > DOCTOR_LIMITS.requestBytes) return Promise.reject(new HostResourceLimit("request frame"));
    const frame = JSON.stringify({ args: modeArgs(mode, "host"), line }) + "\n";
    const bytes = Buffer.byteLength(frame);
    if (this.queue.length >= HOST_LIMITS.queueCount || this.queuedBytes + bytes > HOST_LIMITS.queueBytes)
      return Promise.reject(new HostResourceLimit("analysis queue"));
    return new Promise((resolve, reject) => {
      const job: Job = { frame, bytes, resolve, reject, signal, abort: () => {
        if (this.active === job) this.fail(new Error("analysis cancelled"));
        else {
          const index = this.queue.indexOf(job);
          if (index >= 0) { this.queue.splice(index, 1); this.queuedBytes -= job.bytes; this.finish(job, new Error("analysis cancelled")); }
        }
      } };
      signal?.addEventListener("abort", job.abort, { once: true });
      this.queue.push(job); this.queuedBytes += bytes;
      this.pump();
    });
  }

  private finish(job: Job, error?: Error, result: string | null = null): void {
    job.signal?.removeEventListener("abort", job.abort);
    if (error) job.reject(error); else job.resolve(result);
  }

  private start(): void {
    const child = spawn(process.execPath, [
      `--max-old-space-size=${HOST_LIMITS.heapMiB}`,
      fileURLToPath(new URL("analysis-worker.js", import.meta.url)),
    ], { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", env: quickjsEnvironment(), cwd: CHILD_CWD });
    this.child = child;
    this.closed = new Promise(resolve => child.once("close", () => resolve()));
    let pending = "", bytes = 0, stderrBytes = 0;
    const decoder = new StringDecoder("utf8");
    child.stdin.on("error", () => { if (this.child === child) this.fail(new Error("analysis worker input closed")); });
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.child !== child) return;
      bytes += chunk.length;
      if (bytes > DOCTOR_LIMITS.responseBytes + 1) { this.fail(new HostResourceLimit("analysis response frame")); return; }
      pending += decoder.write(chunk);
      const end = pending.indexOf("\n");
      if (end < 0) return;
      if (end !== pending.length - 1 || !this.active) { this.fail(new Error("invalid analysis response framing")); return; }
      const job = this.active; this.active = undefined;
      clearTimeout(this.timer);
      const result = pending.slice(0, end);
      pending = ""; bytes = 0;
      this.finish(job, undefined, result === "null" ? null : result);
      this.pump();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.length;
      // Do not forward native/parser diagnostics containing source into CLI errors.
      if (this.child === child && stderrBytes > DOCTOR_LIMITS.stderrBytes) this.fail(new HostResourceLimit("analysis diagnostics"));
    });
    child.on("error", () => { if (this.child === child) this.fail(new Error("analysis worker failed to start")); });
    child.on("close", (code, signal) => {
      if (this.child === child) this.fail(new Error(`analysis worker exited (${signal ?? code})`));
    });
  }

  private pump(): void {
    if (this.closing || this.stopping || this.active || !this.queue.length) return;
    if (!this.child) this.start();
    const job = this.queue.shift();
    if (!job) return;
    this.queuedBytes -= job.bytes; this.active = job;
    this.timer = setTimeout(() => this.fail(new HostResourceLimit("analysis operation deadline")), this.operationMs);
    this.child?.stdin.write(job.frame);
  }

  private fail(error: Error): void {
    clearTimeout(this.timer);
    const child = this.child; this.child = undefined;
    if (child) {
      const stopped = this.closed;
      this.stopping = stopped;
      void stopped?.then(() => { if (this.stopping === stopped) { this.stopping = undefined; this.pump(); } });
      child.stdin.destroy();
      // ast-grep inherits the worker's process group on POSIX. Kill the group
      // before awaiting close, including descendants holding inherited pipes.
      if (child.pid && process.platform !== "win32") {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      } else if (child.pid) {
        // taskkill outlives the worker it kills by a moment. It must not start in
        // the caller's working directory, and close() waits for it to exit.
        const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, cwd: CHILD_CWD });
        this.killing = new Promise(resolve => {
          killer.on("error", () => { child.kill("SIGKILL"); resolve(); });
          killer.on("close", code => { if (code !== 0) child.kill("SIGKILL"); resolve(); });
        });
      }
    }
    if (this.active) { this.finish(this.active, error); this.active = undefined; }
    // Never replay the active request: its outcome is unknown. Queued requests
    // have not started and can proceed in a fresh worker after this one closes.
    if (this.closing) {
      for (const job of this.queue.splice(0)) this.finish(job, error);
      this.queuedBytes = 0;
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.fail(new Error("analysis supervisor closed"));
    await this.closed;
    await this.killing;
  }
}

let shared: { supervisor: AnalysisSupervisor; users: number } | undefined;
export function acquireAnalysis(): { supervisor: AnalysisSupervisor; release: () => Promise<void> } {
  const lease = shared ??= { supervisor: new AnalysisSupervisor(), users: 0 };
  lease.users++;
  let released = false;
  return { supervisor: lease.supervisor, release: async () => {
    if (released) return;
    released = true;
    if (--lease.users === 0) {
      if (shared === lease) shared = undefined;
      await lease.supervisor.close();
    }
  } };
}
