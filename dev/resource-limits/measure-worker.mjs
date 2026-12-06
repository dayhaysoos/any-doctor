// Measurement only: exercises the unchanged production runner. Not a supervisor implementation.
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { runDoctor, runDoctorCohort, DOCTOR_POOL_SIZE } from '../../bin/runner.js';
import { observeTransport } from './transport-probe.mjs';

const job = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const transport = job.traceTransport ? observeTransport() : undefined;
const repo = path.resolve(import.meta.dirname, '../..');
const baseline = JSON.parse(fs.readFileSync(path.join(repo, 'test/fixtures/bundled-node-baseline.json'), 'utf8'));
let last = performance.now(), maxHeartbeatGapMs = 0, beats = 0;
const heartbeat = setInterval(() => {
  const now = performance.now();
  maxHeartbeatGapMs = Math.max(maxHeartbeatGapMs, now - last);
  last = now; beats++;
}, 50);
function summarize(result, name) {
  const summary = {
    name, ok: true, files: result.fileCount, findings: result.findings.length,
    findingsSha256: createHash('sha256').update(JSON.stringify(result.findings)).digest('hex'),
    runnerMs: result.durationMs, semantic: result.semantic?.status,
    graphSourceBytes: result.analysisCoverage?.sourceBytes,
    graphIssues: result.analysisCoverage?.issues.length,
    graphWork: result.analysisCoverage?.work,
    semanticIncomplete: result.semantic?.incomplete,
  };
  if (job.baseline) summary.baselineMatch = isDeepStrictEqual(result.findings, baseline[name].findings)
    && isDeepStrictEqual(result.semantic, baseline[name].semantic);
  if (job.synthetic) {
    summary.measurement = JSON.parse(result.findings[0].message);
    summary.correct = summary.measurement.count === job.expectedCount;
    if (job.graph) summary.correct &&= summary.measurement.crossFileEdge === true && summary.graphIssues === 0;
  }
  if (job.reportProgress) console.error('MEASURE_DOCTOR '+JSON.stringify(summary));
  return summary;
}
function failure(e, name) {
  const summary = { name, ok: false, error: String(e?.detail ?? e?.message ?? e).slice(0, 2000), tag: e?._tag };
  if (job.reportProgress) console.error('MEASURE_DOCTOR '+JSON.stringify(summary));
  return summary;
}
const start = performance.now();
let results = [];
try {
  const options = job.programs.map(programPath => ({ programPath, targetDir: job.target }));
  if (job.parallel && job.concurrency && job.concurrency !== DOCTOR_POOL_SIZE) {
    // Calibration-only scheduling of existing runDoctor calls, no production change.
    results = new Array(options.length);
    let cursor = 0;
    await Promise.all(Array.from({ length: job.concurrency }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= options.length) return;
        const name = path.basename(options[i].programPath);
        try { results[i] = summarize(await runDoctor(options[i]), name); }
        catch (e) { results[i] = failure(e, name); }
      }
    }));
  } else if (job.parallel) {
    const rows = await runDoctorCohort(options);
    results = rows.map((r, i) => r.ok ? summarize(r.result, path.basename(job.programs[i])) : failure(r.cause, path.basename(job.programs[i])));
  } else {
    for (const option of options) {
      try { results.push(summarize(await runDoctor(option), path.basename(option.programPath))); }
      catch (e) { results.push(failure(e, path.basename(option.programPath))); }
    }
  }
} catch (e) { results.push(failure(e, 'harness')); }
await new Promise(resolve => setTimeout(resolve, 60));
clearInterval(heartbeat);
transport?.restore();
console.log(JSON.stringify({ results, wallMs: performance.now() - start, maxHeartbeatGapMs, beats,
  node: process.version, memoryAtEnd: process.memoryUsage(), transport: transport?.rows }));
process.exitCode = results.every(r => r.ok && r.correct !== false && r.baselineMatch !== false) ? 0 : 1;
