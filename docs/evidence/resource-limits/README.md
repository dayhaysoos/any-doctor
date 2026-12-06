Current follow-up: [bounded batches and separate guest time](batched-analysis.md).

# Any Doctor resource-limit calibration

Recorded 2026-10-17 America/New_York / 2026-10-18 UTC. Research and measurement only; production runner, SDK, limits, doctors, and package files were not changed.

## Conclusion

**Implementation follow-up:** [Supervised analysis](supervised-analysis.md) records the new process boundary, admission checks, bounded caches, and fresh validation. The original measurements below remain historical evidence for their recorded code hashes.

**Real-project follow-up:** [Sift Skills measurement](sift-skills.md) found that all six bundled doctors hit existing transport budgets even at concurrency one or two; concurrency four triggered the external memory guard. The settings below remain calibration hypotheses, not validated shipping defaults for large applications.

The measurements support supervised analysis, bounded intermediate data, and a smaller default doctor pool. They do **not** establish a portable hard total-memory guarantee, or a universal repository-size ceiling.

Use **two active doctors and one active expensive analysis request** as the next implementation's starting hypothesis. Retain the existing **128 MiB guest WASM ceiling** initially. A **1 GiB analysis-worker old-space allowance** is a defensible desktop calibration point for the current graph implementation: 512 MiB failed a 10,000-file synthetic graph, while 1 GiB completed it. This is a V8 heap allowance, not an RSS or process-tree ceiling, and must not be advertised as one. Re-measure the new process topology before choosing a shipping aggregate memory limit.

Do not set a 10,000-file coverage cutoff. Listing 100,000 files already works. The important failures are work-specific: the SDK call counter, fully materialized search replies, and project-graph memory amplification.

## Method and provenance

- Machine: Apple M1 Pro, arm64, 10 logical CPUs, 16 GiB RAM, macOS 26.6.2 (25G83).
- Primary runtime: Node 26.5.0. Node 22.22.2 receives a separate smoke run, not the entire calibration matrix.
- Checkout: `security/quickjs-sandbox`, HEAD `1711d819be3b6fdbfb08e6734f76c71c28ab47ec`, with the pre-existing uncommitted mandatory-QuickJS work. Every evidence file records SHA-256 hashes of source, generated code, doctors, dependencies' lockfile, and the saved findings oracle. HEAD alone is not the tested artifact.
- Compiled TypeScript into a temporary directory and compared every emitted file against `bin/`: exact match. No rebuild was written into the checkout.
- Each benchmark uses the actual `runDoctor` / `runDoctorCohort` path. The pool-of-two comparison schedules existing `runDoctor` calls in the harness; it does not change the production scheduler.
- Each job starts a fresh parent process. Input files are newly created or copied from this repository; filesystem caching is warm. Most conditions have two repetitions. These are sizing observations, not statistical tail-latency estimates.
- An external Python controller samples **summed process-group RSS** every approximately 100 ms, records parent/child contributions, and kills the process group on a 45-second wall timeout, 1.5 GiB sampled RSS threshold, or 1 MiB per-stream output threshold. Core dumps are disabled. Sampling can miss peaks, and summing RSS counts shared pages more than once; this is not kernel memory enforcement.
- The benchmark parent uses `--max-old-space-size=512`, except the explicit 1 GiB graph comparison. Production child flags and QuickJS limits remain unchanged. Heap-limit failures below are failures under this deliberately applied experiment setting.
- Raw artifacts record errors, exits, latency, per-process-group samples, dependency versions, and unchanged-production hashes. Synthetic inputs contain no secrets. No unrelated repository was scanned.

## Observed workloads

Wall time includes process startup, measurement overhead, and a 60 ms heartbeat drain. Memory is the largest **sampled combined RSS** across repetitions, rounded to MiB. Rows are from [calibration-v26.5.0.json](calibration-v26.5.0.json) unless otherwise stated.

| Workload | Median wall time | Peak sampled MiB | Outcome |
|---|---:|---:|---|
| Inventory, 1,000 tiny files | 0.54 s | 251 | Exact count returned |
| Inventory, 10,000 tiny files | 0.64 s | 253 | Exact count returned |
| Inventory, 100,000 tiny files | 1.70 s | 365 | Exact count returned |
| Read all 10,000 tiny files | 1.85 s | 300 | Exact count returned |
| Read all 100,000 tiny files | 8.91 s | 389 | Refused at the existing SDK call ceiling |
| Search, 10,000 matching files | 1.20 s | 387 | Exact match count returned |
| Search, 100,000 matching files | 5.10 s | 749 | Host response exceeded its limit |
| Project graph, 1,000 files | 0.85 s | 380 | Distant consumer edge retained |
| Project graph, 5,000 files | 2.08 s | 672 | Distant consumer edge retained |
| Project graph, 10,000 files, 512 MiB parent heap | 3.08 s to abort | 723 | Parent V8 heap exhausted; not a successful scan |
| Project graph, 10,000 files, 1 GiB parent heap | 3.38 s | 1,034 | Exact count and distant edge retained |
| Read 1,000 files of 16 KiB each | 0.86 s | 301 | All 15.6 MiB read |
| Bundled Convex doctor, one file with 100 assignments | 0.71 s | 273 | Completed |
| Bundled Convex doctor, one 49 KiB file with 1,000 assignments | 14.49 s | 472 | Completed |

The tiny-file corpus contains one exported arithmetic expression per file: 100,000 files total only 3.5 MiB of source. The graph corpus adds an import/use from the last file to the first; it verifies a distant relation but is not a dense dependency graph. The 16 KiB corpus pads files with comments and measures reading, not equivalent AST complexity. The Convex case exercises the existing expensive builder-assignment shape; zero findings is not a certification that the code is semantically clean.

The 512 MiB graph failure was repeated in [graph-validation-v26.5.0-heap512.json](graph-validation-v26.5.0-heap512.json): both runs report `FATAL ERROR ... JavaScript heap out of memory`. A loader remained after the parent aborted; the harness killed it and verified zero processes left in the group. Raising only the experimental heap allowance to 1 GiB made both runs succeed, with matching findings hashes and retained cross-file edges: [graph-validation-v26.5.0-heap1024.json](graph-validation-v26.5.0-heap1024.json). This is evidence for moving analysis out of the CLI parent, not evidence of production supervision already being implemented.

## Concurrency comparison

Six existing doctors scanned a frozen copy of this project's `src/`, `package.json`, and `tsconfig.json`: 54 inventory files / 647,913 bytes, with 51 diagnostic source files. This is a real source snapshot, not a complete application checkout. It has seven consumer-coverage issues (including unresolved references outside the snapshot), so successful execution is not a claim of complete semantic coverage.

The dedicated [concurrency-v26.5.0.json](concurrency-v26.5.0.json) comparison runs each setting twice. Every doctor produces identical findings hashes in all six runs. Exact values are recorded there; the table below uses median wall times and maximum sampled combined memory.

| Active doctors | Median wall time | Maximum sampled combined MiB | Findings |
|---:|---:|---:|---|
| 1 | 12.48 s | 617 | Identical hashes |
| 2 | 7.79 s | 777 | Identical hashes |
| 4 | 5.93 s | 1224 | Identical hashes |

The ordinary sample application was also run sequentially and with four doctors. All six doctors' findings and semantic reports matched the fixed pre-QuickJS oracle. This is targeted compatibility evidence, not a full regression suite or security proof.

## Consequences for default policy

| Setting | Candidate for the next implementation | Evidence / qualification |
|---|---|---|
| Doctor concurrency | 2 by default; allow trusted override | Measured middle ground between one and four. The new supervisor adds overhead and must be recalibrated. |
| Expensive host analysis | 1 active request per shared analysis process | Avoid multiplying project graphs; existing synchronous parent already serializes this work. This is an architectural proposal, not a measured new worker pool. |
| Guest WASM memory | Keep 128 MiB initially | Existing doctors and successful synthetic cases fit. This does not include the trusted Node host. |
| Analysis old-space | Test 1 GiB desktop allowance; 512 MiB as an explicitly more restrictive option | Controlled 10,000-file comparison establishes the difference. It does not establish a universal safe RSS limit or low-memory-device default. |
| Guest execution time | Start with existing 30 s as a provisional computation allowance; separate trusted waits | The expensive single-file case takes about 14.5 s here. Queue/SDK waiting currently consumes the same deadline and must be accounted for separately. Do not turn this into a whole-repository deadline. |
| SDK call allowance | Redesign accounting before promising large scans | The current 50,000-call ceiling rejects an otherwise modest 100,000-file read. Support legitimate inventory traversal while independently bounding repeated work, processing time, and transfer volume. No evidence justifies a replacement constant yet. |
| Response size | Keep explicit refusal for oversized complete results; bound construction before serialization | A 100,000-match result is rejected only after parent memory has grown substantially. Paging would need an additional API; silently truncating an existing array would be incorrect. |
| Repository/batch size | No arbitrary file-count coverage cutoff | Source count, byte volume, AST complexity, result size, and graph footprint behave differently. Batch/caching targets need measurements of the revised implementation. |
| Aggregate memory ceiling | Not finalized or portably certified | Platform feasibility remains separate from workload sizing. |

The 100,000-match search produced a parent heartbeat gap of approximately 3.9 seconds before rejection. The 5,000-file graph produced a gap around one second. Concurrency control alone does not make that synchronous parent work interruptible.

## Platform constraint result

Full sources and local probes are in [platforms.md](platforms.md) and [platform-probes.json](platform-probes.json).

- **macOS measured:** a 16 MiB V8 old-space setting still permits a touched 64 MiB Buffer or WASM allocation and approximately 112 MiB RSS. `RLIMIT_AS` / `RLIMIT_RSS` are aliases and limit virtual address space; tested small allowances were rejected, while enormous virtual allowances succeeded. These probes do not provide a practical aggregate physical-memory ceiling or prove every native alternative impossible.
- **Windows documentation only:** Job Objects are a plausible native-helper mechanism for aggregate committed-memory limits and descendant cleanup. Execution and npm packaging remain untested.
- **Linux documentation only:** cgroup v2 can enforce a group memory policy when delegation and the memory controller are available. An unprivileged npm invocation cannot assume that access. Neither delegated nor non-delegated execution was tested here.

An ordinary installation and a hard total-memory guarantee on every supported system are **not yet jointly validated**. Do not publish the stronger guarantee based on heap flags, polling, or this benchmark.

## Reproduce

From the repository root on macOS, with installed dependencies and matching generated `bin/`:

```sh
python3 dev/resource-limits/platform-probe.py
python3 dev/resource-limits/measure.py --suite smoke
python3 dev/resource-limits/measure.py --suite calibration
python3 dev/resource-limits/measure.py --suite graph-validation --heap-mib 512
python3 dev/resource-limits/measure.py --suite graph-validation --heap-mib 1024
python3 dev/resource-limits/measure.py --suite concurrency
python3 dev/resource-limits/measure.py --suite smoke --node /absolute/path/to/node22
```

The harness deletes its synthetic inputs after completion and retains aggregate evidence. Expected resource-limit failures are recorded as failed workload rows; the measurement script itself can exit successfully after recording them. Do not treat its exit code as an all-workloads-pass verdict. These scripts are macOS calibration tools, not production supervisors or portable enforcement helpers.

## Remaining validation before shipping defaults

1. Native execution of Windows Job Object enforcement and Linux delegated/non-delegated behavior; select and test a supported macOS mechanism before claiming equivalent enforcement.
2. Repeat measurements after supervision, bounded allocation, and cache changes. A new process layout changes baseline overhead and memory duplication.
3. Exercise low-memory machines and real larger applications with dense dependency graphs. These local two-repeat measurements do not support universal percentile guarantees.
4. Measure data builders and caches to choose byte/node retention thresholds. Do not infer a cache size from whole-process RSS alone.
5. Preserve full-result semantics, source-integrity checks, honest incomplete outcomes, and owned-descendant cleanup in later adversarial tests.
