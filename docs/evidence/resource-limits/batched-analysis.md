# Bounded batches and separate guest time

This follow-up supersedes the work-accounting and project-AST-retention portions
of [supervised analysis](supervised-analysis.md). Historical failed Sift runs
remain evidence of those earlier builds, not results for the new runner.

## Mechanisms

- `callIdentityBatch` and `recipes.batch` accept up to 128 operations for one
  authorized source file. The host checks one source digest, acquires one model,
  and answers in order. No file, candidate, or relationship is silently dropped.
  Async and Effect doctors use these endpoints; individual methods remain valid.
- Guest time uses a monotonic elapsed clock, including setup and bridge copying;
  it is not an operating-system CPU quota. Time inside a dispatched SDK operation is
  excluded, including queue waits, parsing and serialization on the host. Guest
  JSON encoding/decoding and computation still consume the 30-second allowance.
  Host calls cannot reset spent guest time. The separate 30-second active-host
  deadline and five-minute outer loader watchdog remain in force.
- Guest work accounting charges each batch item. Whole-scan ceilings are
  1,000,000 operations, 64 MiB of requests and 1 GiB of responses. Each authorized
  file retains ceilings of 50,000 operations, 16 MiB requests and 128 MiB
  responses; non-file operations share one separate scope. Switching files does
  not replenish a spent allowance. These are cumulative transfer/work ceilings,
  not allocations or permission grants.
- Per-frame limits remain 1 MiB request and 32 MiB response. WASM memory remains
  128 MiB, source reads 8 MiB, and findings 10,000 / 4 MiB. Recipe-produced
  findings now share SDK report admission and the loader-wide report sink,
  including batched/caught floods and repeated verification fixtures.
- Consumer analysis retains bounded global export/link/evidence facts and
  captured source, but visits one file's syntax/scope model at a time in two
  passes. The 250,000-node per-file admission remains; an 8,000,000-node total
  parse-work allowance replaces retaining 1,000,000 nodes simultaneously.
  The 64 MiB source and 500,000 graph-entry limits remain unchanged. The result
  records actual parse-work and graph-entry counts for calibration.
- Parent host transport remains single-flight with bounded queueing and fixed
  cumulative 64 MiB request / 1 GiB response ceilings per loader. Worker crashes,
  cancellation and deadlines remain externally supervised.

These limits preserve the existing capability boundary: mandatory QuickJS,
source-inventory authorization, secret exclusions, scrubbed child environment,
no network/Node/import capabilities and no fallback runner. More cumulative
legitimate work is permitted; repeated malicious work remains finite. Heap and
admission controls are not a portable hard cap on aggregate physical memory.

## Validation

[Validation manifest](batched-validation.json) records the frozen code/test hashes:

- `npm run build` passed.
- Node 26.5.0: **1,166 tests passed**, zero failures/skips, 115.8 seconds with
  `node --test --test-concurrency=4`.
- Node 22.22.2: **46 resource and security tests passed**, zero failures/skips,
  7.5 seconds.
- The full suite includes all 370 bundled certification rows and the fixed
  pre-QuickJS metadata/findings/semantic oracle. No oracle was regenerated.
- The semantic mutation controls still reject wrong certainty even when finding
  projections are unchanged; their injection point was updated for the shared
  single/batch recipe result handler.

The tests exercise exact unsafe/safe/shadowed call behavior, source changes,
secret-file refusal, caught batch/report floods, per-operation and per-file work
accounting, and slow host responses followed by malicious guest computation.
The guest-clock regression fails against a temporary copy with the prior
wall-clock behavior and passes with host-wait exclusion.


## Calibration rationale

The diagnostic full-Sift run completed all six doctors with 711 diagnostic
source files under the existing default scope. Its cross-file graph retained
all 2,083 eligible reference files, including 930 JSON files; no scope exclusions
were added to obtain completion. The graph took 3,121,466 syntax-node visits
across two passes and retained 35,802 accounted graph entries. The new 8-million
work ceiling provides headroom while keeping the old per-file admission and
retained-graph ceilings.

That run's actual forwarded host responses were about 216–453 MiB per doctor.
Effect used 46.57 MiB of host requests, exceeding the old 16 MiB total; other
requests were smaller. Guest transfers additionally include direct source reads
and repeated copied coverage. The 64 MiB / 1 GiB scan allowances cover the full
observed workload without changing single-frame, per-file repeated-work,
WASM-memory, finding, or source-capture limits. These observations support this
workload, not a universal maximum repository size or latency guarantee.

The diagnostic transport observer's per-loader forwarded byte totals and
request counts are useful; its shared `active` heuristic can misattribute
candidate-response sizes during concurrent runs. Do not use those candidate
sizes or associated file names as precise per-request measurements.

## Final Sift measurements

[Raw two-run evidence](sift-skills-batched-v26.5.0.json), macOS arm64,
Node 26.5.0, production two-doctor cohort with one supervised analysis worker:

| Run | Wall time | Peak sampled combined RSS | Peak parent RSS | Largest parent heartbeat gap | Doctors completed |
|---|---:|---:|---:|---:|---:|
| 1 | 155.08 s | 1,430.4 MiB | 440.3 MiB | 124.0 ms | 6/6 |
| 2 | 152.88 s | 1,466.1 MiB | 450.8 MiB | 127.0 ms | 6/6 |

Finding content matches across both runs. Five doctors have identical raw
finding hashes. Effect's raw order differs: a follow-up reproduced both hashes
and confirmed identical sorted complete-record hashes, including evidence;
see [ordering validation](effect-finding-order-validation.json). No fields or
duplicates are discarded by that comparison. Detector behavior was not changed
to normalize ordering.

Counts: Async 9, Convex 138, Deepgram 0, Effect 90, OpenRouter 15, Slop 64.
These are completed executions, not independently adjudicated findings or a
claim that every semantic question was resolved. Existing unknowns remain
visible; Slop records 21 project coverage issues in both runs.

The target remained at `455cfd2d08e971a57f0d3fb63becaa6652892b53` with unchanged
Git status, source hashes and inventory. Production code and test hashes also
remained unchanged during final verification. No external guard fired and zero
owned child processes remained **before** harness cleanup in either run.

The harness uses a 1 GiB parent V8 old-space setting, a 1.5 GiB sampled aggregate
RSS guard and a 210-second job watchdog. The parent heap setting and RSS guard
are measurement controls, not production OS enforcement. The production
analysis worker itself has the 1 GiB old-space limit. Sampled RSS can miss peaks
and sum shared pages more than once; Windows and Linux remain unvalidated here.
Do not compare these complete-run times as a speed regression against earlier
time-to-failure measurements.

Reproduce (writes the named evidence file):

```sh
npm run build
python3 dev/resource-limits/measure-project.py /Users/nickdejesus/Code/sift-skills --concurrency 2 --label batched --repeats 2
```

