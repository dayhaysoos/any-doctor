# Sift Skills: real-checkout resource measurement

Measured on the same macOS 26.6.2 / Node 26.5.0 / 16 GiB machine as the earlier calibration. This follow-up scans the actual `/Users/nickdejesus/Code/sift-skills` checkout; it does not copy a subset, adjust its exclusions, or change its files.

## Result

**The current mandatory-QuickJS runner cannot complete the six bundled doctors on this checkout within its existing limits.** Reducing concurrency alone does not fix the failures. This supersedes any interpretation of the earlier small-source benchmark as establishing adequate production defaults.

| Active doctors | Time until outcome | Maximum sampled combined RSS | Outcome |
|---:|---:|---:|---|
| 1 | 56.2 s | 990 MiB | All six doctors refused by existing transport limits |
| 2 | 32.9 s | 1,311 MiB | Same six transport-limit failures |
| 4 | 8.6 s | 1,544 MiB | External benchmark memory guard terminated the process group; scan incomplete |

These are single observations per concurrency setting, not latency percentiles. The four-doctor row is a terminated run, not a faster successful scan. RSS is sampled approximately every 100 ms and summed across the process group, including shared pages; the guard is not a kernel memory ceiling.

The benchmark parent had a 1 GiB old-space allowance, a 1.5 GiB sampled process-group RSS stop, disabled core dumps, and a 210-second outer wall deadline to allow a six-doctor sequential cohort. The production guest's existing 30-second evaluation limit and other limits were unchanged. The longer harness deadline does not increase a doctor's permission or evaluation allowance.

## Target and scope

- Target HEAD: `455cfd2d08e971a57f0d3fb63becaa6652892b53`.
- Branch: `fix/chat-results-pipeline-review`.
- Existing untracked research document preserved; Git status and all analyzed input hashes matched before/after the measured cohort runs.
- Analysis inventory: **2,083 files / 40,357,124 bytes (38.5 MiB)**. This includes **1,153 JS/TS-family files and 930 JSON files**. It is not a count of 2,083 application source modules.
- Inventory roles: 1,639 authored, 423 test, 21 generated reference files. Individual doctor diagnostic scope still follows the current runner's test/generated exclusions.
- Major directories: `convex` 546 inventory files / 7.0 MiB; `src` 474 / 3.9 MiB; `docs` 901 / 26.4 MiB. The saved JSON evidence under `docs` is part of the current whole-project analysis inventory. It was not silently excluded to obtain a better result.
- Hidden files/directories, dependency directories, and symlinks follow existing inventory exclusion policy. Environment files were not read as benchmark inputs. No Sift application, package script, or project-authored doctor was executed.

## Individual outcomes at concurrency one and two

| Bundled doctor | Existing failure |
|---|---|
| async | `doctor output limit exceeded: host response` |
| convex | `doctor output limit exceeded: host response` |
| deepgram | `doctor output limit exceeded: host response` |
| effect-v4-kitlangton | `doctor output limit exceeded: host request total` |
| openrouter | `doctor output limit exceeded: host response` |
| slop | `QuickJS response limit exceeded` |

Both response errors combine a per-message ceiling and a cumulative ceiling, so the error string alone does not identify which threshold was reached. The follow-up transport observer records byte counts and operation names without recording query payloads or source text. Observer timings are diagnostic only and are not substituted into the comparison table above.

The diagnostic rerun reproduced all six failures with unchanged inputs and production code:

| Doctor | Observed threshold |
|---|---|
| async | Candidate host replies totaled 137,560,444 bytes, crossing the 128 MiB cumulative ceiling |
| convex / deepgram | Each totaled 134,988,167 candidate reply bytes, crossing 128 MiB |
| openrouter | Candidate replies totaled 135,197,911 bytes, crossing 128 MiB |
| effect-v4-kitlangton | 33,055 requests totaled 16,777,489 bytes, crossing the 16 MiB cumulative request ceiling; 32,992 were `call-identity` operations |
| slop | Guest response-budget failure after 131,387,798 host reply bytes; guest accounting also includes SDK replies outside this observed pipe |

For the four host-response failures, the largest single reply was **7,010,427 bytes (6.69 MiB)**, well below the 32 MiB per-message ceiling. Their failure was cumulative traffic, not one oversized message. The largest reply described calls in `convex/schema.ts`. Candidate totals include the final reply refused before forwarding.

Slop failed at `ctx.analysis.calls(file)` for the same schema file. Its observed host traffic was about 125.3 MiB; additional guest SDK replies, including file reads, count against the guest's separate response allowance. A cumulative guest-budget failure is the supported inference, but this probe did not directly measure the guest counter.

This distinguishes total bytes processed over a scan from memory retained at one instant. It also exposes expensive API usage: tens of thousands of small identity queries and megabyte-scale call models sent to multiple doctors. The trace does not measure cache effectiveness or prove which optimizations will preserve behavior; those need a subsequent implementation experiment.

## Design consequence

Keep supervised analysis and pre-allocation accounting as priorities. **Two concurrent doctors is only a provisional concurrency setting; it is not sufficient to make Sift work with the current budgets.** Separate retained/in-flight memory from cumulative bytes that have already been processed. Cumulative work still needs finite abuse limits, but the current fixed totals reject this legitimate workload.

Do not simply increase every ceiling until this scan passes. First distinguish repeated full-model transfers, unique source traversal, and retained graph data; bound memory before assembling responses, preserve complete-result semantics, and measure the revised path against this checkout. The evidence does not yet select a replacement cumulative limit or justify relaxing memory containment.

No findings from these failed scans should be interpreted as a complete Sift assessment. No production runner or Sift source changes were made.

## Evidence and reproduction

- [Uninstrumented cohort measurements](sift-skills-v26.5.0.json): source and production hashes, target state, exact errors, sampled memory, cleanup status.
- [Transport diagnostics](sift-skills-transport-v26.5.0.json): instrumented sequential rerun, kept separate from performance measurements.

```sh
python3 dev/resource-limits/measure-project.py /Users/nickdejesus/Code/sift-skills
python3 dev/resource-limits/measure-project.py /Users/nickdejesus/Code/sift-skills --concurrency 1 --trace-transport
```

All benchmark evidence is stored in Any Doctor, not Sift Skills. Input hashes detect concurrent edits; a future rerun on another HEAD is a different workload.
