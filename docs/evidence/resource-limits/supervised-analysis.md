> Follow-up: [bounded batches and separate guest time](batched-analysis.md)
> supersedes the work accounting and AST retention below. Measurements here
> describe the earlier supervised build.

# Supervised analysis implementation

Implementation work on `security/quickjs-sandbox`, 2026-10-18. This records the
first host-resource phase; it does not claim a completed cross-platform sandbox
audit or that Sift now completes under the unchanged total-work allowances.

## Boundary and ownership

The runner services search and analysis in a separate trusted Node process.
Concurrent loaders share one worker through reference-counted leases; a cohort
owns a lease until all its doctors settle. One operation executes at a time.
The worker never evaluates doctor code. QuickJS remains mandatory in the loader.
Requests carry runner-authored mode information, never a guest-selected worker
executable or permission policy. The worker receives a scrubbed environment.

The parent enforces a 30-second deadline per active host operation. Timeout,
cancellation, process failure, or malformed/oversized output fails the affected
work explicitly. The active request is rejected, not silently replayed. Queued
requests have not started and proceed in a fresh worker after cleanup. Loader completion
cancels its outstanding operation; releasing the last lease kills and awaits the
worker. POSIX cleanup kills its process group, including native search children.
Windows uses `taskkill /T /F`; this path still needs native Windows validation.
Abrupt supervisor death is not a validated process-tree cleanup guarantee.

The default doctor pool is two. The worker has a 1 GiB V8 old-space allowance;
this does not cap native allocations, Buffers, RSS, or the process tree. There is
no claim of a hard portable aggregate memory ceiling.

## Admission and retention

Policy is in `src/host-limits.ts`, separate from guest policy. No repository or
doctor-provided setting can raise these limits.

| Resource | Bound / behavior |
|---|---|
| Queued host work | 8 requests, 4 MiB encoded queue bytes; one active request separately |
| Loader protocol | One request awaiting a reply; pipelining refused |
| Source read / parser input | Existing 8 MiB per-file allowance, descriptor-bounded reads |
| Project source capture | 64 MiB cumulative UTF-8 source, checked before each read and before retaining decoded text |
| Discovery | Incremental directory reads; 500,000 visited entries, 100,000 inventory entries, 16 MiB accounted path metadata, depth 128 |
| AST expansion | 250,000 nodes per file, depth 256 before scope/model construction |
| Project AST retention | 1,000,000 nodes across the captured project |
| Graph expansion | 500,000 accounted origin/evidence/propagated-export entries, reserved before insertion |
| Host model caches | 48 MiB accounted data split across bindings, spans, and calls; at most 128 entries each |
| SDK cache per loader context | 24 MiB models, 8 MiB source; at most 128 entries each |
| Native search output | 32 MiB buffered output instead of the previous 256 MiB |
| Response serialization | Bounded traversal before encoding; existing 32 MiB frame ceiling |

Admission fails explicitly; it never truncates an existing complete-array API.
Project analysis retains cross-file relationships across the captured inventory.
Cache identities include the target root, preserving relative paths when nested targets share a worker.
The source digest ledger survives cache eviction, so eviction cannot hide edits
made after an earlier read. Cache accounting includes estimated structural
storage; it is not a measurement of exact V8 retention. Oversized cache entries
are served within response limits but not retained. The synchronous, weighted
cache is intentional: Effect Cache's entry-count capacity does not implement
byte-weighted admission for these synchronous parser and SDK APIs.

Input limits apply before native parsing. AST checks run after native parsing
but before scope/model expansion, and serializer checks run after model
construction but before allocating its encoded copy. These checks do not cover
every allocation inside native parsers or graph builders; the external deadline
and worker isolation are additional protections, not a replacement for OS memory
enforcement.

## Scope retained for later work

The 16 MiB cumulative request allowance, 128 MiB cumulative response allowance,
50,000 SDK-call allowance, and 30-second guest evaluation deadline are unchanged.
Guest evaluation still counts host waits. This phase does not implement batched
semantic queries, paged results, independent guest computation accounting,
retained partial findings, or workload-scaled total allowances. Sift must be
remeasured rather than assumed fixed by the new topology.

## Validation

Final source, generated code, and test hashes were unchanged throughout the final
checks and match the final Sift benchmark. See [validation provenance](supervised-validation.json).

- Build passed. Node 26.5.0 full regression suite: **1,155 passed, zero failed**.
- Node 22.22.2 host-resource and malicious-doctor limit checks: **35 passed, zero failed**.
- Real subprocess checks cover worker death, queued-work recovery, cancellation,
  external termination of a stalled worker, refusal of queue floods, cleanup,
  bounded source/model admission, and cache eviction with source-integrity checks.
- The nested-target cache test first failed against the prior build with
  `nested/item.ts` where `item.ts` was required; it passes with root-scoped keys.
- Existing QuickJS checks cover `.env` variants, symlinks, inherited secrets,
  unavailable Node/network capabilities, memory exhaustion, caught output floods,
  and bundled doctor fixture compatibility. These are targeted checks, not a
  proof against every hostile program or filesystem race.

## Sift result

Actual target: `/Users/nickdejesus/Code/sift-skills`, HEAD
`455cfd2d08e971a57f0d3fb63becaa6652892b53`, 2,083 eligible files / 38.5 MiB.
Input hashes, target HEAD, and target Git status were unchanged. No Sift scripts
or project-authored doctors were executed. All six bundled doctors ran through
the mandatory QuickJS path.

| Measurement | Time until failure outcomes | Peak combined RSS | Peak CLI-parent RSS | Largest parent heartbeat gap |
|---|---:|---:|---:|---:|
| Prior runner, two doctors | 32.9 s | 1,311 MiB | 633 MiB | 279 ms |
| Initial supervised build, one doctor | 108.8 s | 904 MiB | 260 MiB | 92 ms |
| Initial supervised build, two doctors | 75.6 s | 1,031 MiB | 219 MiB | 103 ms |
| **Final build, default two doctors** | **62.5 s** | **1,213 MiB** | **305 MiB** | **71 ms** |

These are single observations of **incomplete scans**, not successful-scan
throughput or latency percentiles. The new process boundary, preflight traversal,
and cache eviction introduce overhead. Results vary; the final memory result is
higher than the initial supervised run and must not be replaced with that more
favorable observation.

**All six doctors still fail on Sift.** On the final build, Async, Convex,
Deepgram, and OpenRouter hit cumulative host-response limits; Effect hits the
cumulative host-request limit; Slop hits the guest response limit. In the initial
two-doctor run, Async and Effect instead reached the guest deadline, which still
counts queue/host waiting. Neither supervised cohort required the external
benchmark memory/time guard. Every measured run finished with zero remaining
benchmark processes before external cleanup.

The final default-pool measurement uses the real `runDoctorCohort` scheduler.
The one-doctor comparison schedules `runDoctor` sequentially. The updated harness
samples descendants across process groups so detached analysis workers are
included. Sampling can miss peaks or short-lived descendants and counts shared
pages more than once; this remains an emergency guard, not kernel enforcement.

- [Final Sift measurement](sift-skills-supervised-v26.5.0.json)
- [Initial supervised measurements](sift-skills-supervised-initial-v26.5.0.json),
  before final path-metadata/decoded-source admission and root-scoped cache-key refinements
- [Prior runner measurement](sift-skills-v26.5.0.json)

Next work remains bounded batch/projection APIs, accounting guest execution
separately from host waiting, and evidence-based total-work allowances. Keep
capability restrictions, guest memory, output caps, and host admission intact
while making that path efficient enough for Sift. This implementation is the
host-resource foundation, not completion of the all-doctors-on-Sift acceptance gate.

Reproduce the final workload:

```sh
python3 dev/resource-limits/measure-project.py /Users/nickdejesus/Code/sift-skills --concurrency 2 --label supervised
```
