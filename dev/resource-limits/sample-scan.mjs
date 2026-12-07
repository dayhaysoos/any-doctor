#!/usr/bin/env node
// Rough, portable memory observation: runs every bundled doctor over a frozen
// copy of this repository's own sources through the real CLI, and samples the
// resident memory of the CLI's whole process tree while it runs.
//
// This is an observation of one workload on one machine. It is not a limit,
// and sampling can miss a short peak. The careful measurements, taken with a
// different controller on macOS, are in docs/evidence/resource-limits.
//
// Usage: node dev/resource-limits/sample-scan.mjs [repetitions]
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const repetitions = Number(process.argv[2] ?? 2);
const windows = process.platform === "win32";
const MIB = 1024 * 1024;

// Every process as [pid, parent pid, resident bytes]. On Windows the figure is
// the working set, the closest counterpart of resident set size.
function posixTable() {
  const listed = spawnSync("ps", ["-axo", "pid=,ppid=,rss="], { encoding: "utf8" });
  return listed.stdout.trim().split("\n").map(line => line.trim().split(/\s+/).map(Number)).map(([pid, parent, kib]) => [pid, parent, kib * 1024]);
}

// One PowerShell process prints a table per line for as long as it lives;
// starting PowerShell for every sample would take longer than the scan.
function windowsSampler(onTable) {
  const script = "while ($true) { $rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize | ForEach-Object { \"$($_.ProcessId),$($_.ParentProcessId),$($_.WorkingSetSize)\" }; [Console]::Out.WriteLine($rows -join ';'); Start-Sleep -Milliseconds 100 }";
  const shell = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "ignore"] });
  let pending = "";
  shell.stdout.setEncoding("utf8").on("data", chunk => {
    pending += chunk;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (line) onTable(line.split(";").map(row => row.split(",").map(Number)));
    }
  });
  return () => shell.kill();
}

function treeBytes(table, root) {
  const children = new Map();
  for (const [pid, parent] of table) children.set(parent, [...(children.get(parent) ?? []), pid]);
  const resident = new Map(table.map(([pid, , bytes]) => [pid, bytes]));
  let total = 0, processes = 0;
  for (const queue = [root]; queue.length > 0;) {
    const pid = queue.pop();
    if (!resident.has(pid)) continue;
    total += resident.get(pid); processes += 1;
    queue.push(...(children.get(pid) ?? []));
  }
  return { total, processes };
}

function frozenSources() {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "any-doctor-sample-"));
  fs.cpSync(path.join(repo, "src"), path.join(target, "src"), { recursive: true });
  for (const file of ["package.json", "tsconfig.json"]) fs.copyFileSync(path.join(repo, file), path.join(target, file));
  return target;
}

async function once(target) {
  const started = performance.now();
  const child = spawn(process.execPath, [path.join(repo, "bin", "cli.js"), "run", "--all", target, "--format", "json"], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "", peak = 0, peakProcesses = 0, samples = 0;
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.resume();
  const observe = table => {
    const { total, processes } = treeBytes(table, child.pid);
    if (processes === 0) return;
    samples += 1;
    if (total > peak) { peak = total; peakProcesses = processes; }
  };
  const stop = windows ? windowsSampler(observe) : (timer => () => clearInterval(timer))(setInterval(() => observe(posixTable()), 100));
  const status = await new Promise(resolve => child.on("close", resolve));
  stop();
  const wallMs = Math.round(performance.now() - started);
  const report = JSON.parse(stdout);
  return {
    wallMs, status, samples, peakMiB: Math.round(peak / MIB), peakProcesses,
    files: report.fileCount, doctors: report.groups.length + report.crashed.length,
    findings: report.counts.total, stopped: report.crashed.map(entry => entry.id),
  };
}

const target = frozenSources();
try {
  const runs = [];
  for (let index = 0; index < repetitions; index++) runs.push(await once(target));
  console.log(JSON.stringify({
    platform: process.platform, arch: process.arch, node: process.versions.node,
    cpus: os.cpus().length, totalMemoryMiB: Math.round(os.totalmem() / MIB),
    workload: "every bundled doctor over a copy of this repository's src/, default concurrency",
    maxPeakMiB: Math.max(...runs.map(run => run.peakMiB)), runs,
  }));
} finally {
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
