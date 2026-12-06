# QuickJS runner boundary

On `security/quickjs-sandbox`, QuickJS is the mandatory runner for all Doctor
execution, including metadata and fixture modules. No environment opt-in is
needed; the former `ANY_DOCTOR_QUICKJS_PROTOTYPE` variable has no effect. There
is no Node fallback, including when QuickJS initialization fails. This is a
local implementation, not a published release or completed security audit.

The host now uses [supervised analysis and bounded caches](evidence/resource-limits/supervised-analysis.md).
That document records host admission limits separately from the guest limits below.

## Run it

```sh
npm run test:security
node bin/cli.js run doctors/async.mjs fixtures/sample-app --format json
node bin/cli.js verify --all
```

These commands use the same runner on every platform; local test results below
do not establish Windows or Linux validation. The integration suite exercises
the actual runner, loader, and host-analysis channel. Bundled results are checked
against `test/fixtures/bundled-node-baseline.json`, captured from the former Node
path before its removal, as well as the doctors' own fixture expectations.
The escape probe uses only synthetic temporary markers and a localhost listener.

## What changes

- The runner performs its static gate, starts its child loader, forwards bounded
  analysis/search requests to a supervised host process, and decodes results.
- The loader always reads Doctor and fixture
  source as text and evaluates it in `quickjs-emscripten@0.32.0`. It never
  imports those modules into Node. Initialization or execution failure does
  not fall back to Node.
- One WASM instance belongs to each Doctor loader process. Metadata,
  fixtures, and each Doctor invocation use fresh runtime/context instances.
  Module state therefore does not persist across certification fixtures.
- Only explicit SDK methods are exposed. Arguments and return values cross
  as JSON strings. No live Node objects, functions, or Error instances are
  returned to Doctor code. Function constructors remain inside QuickJS.
- Source reads and file-specific analysis/report requests must name an
  entry in the existing source inventory. Tests and generated source can
  supply evidence, but arbitrary `.env` files and symlinks are excluded.
  The existing SDK also validates realpath containment when reading.
- A small URL adapter supports the read operations used by Deepgram. Node
  parses primitive URL strings and returns copied fields/query entries;
  the guest gets no host URL object and no networking capability. This is
  not a complete mutable WHATWG URL/URLSearchParams implementation.
- Guest memory has a **128 MiB WebAssembly linear-memory maximum**, including
  engine overhead, rather than relying on `setMemoryLimit` alone. Startup
  verifies that the binding uses the supplied memory. The stack setting is
  512 KiB and the interpreter allowance is 30 seconds of guest execution per evaluation, excluding trusted SDK work and waiting.
  `ANY_DOCTOR_QUICKJS_TIMEOUT_MS` permits a trusted caller to select
  10–30,000 ms; tests shorten it for loop probes.
- The QuickJS child receives only the optional timeout,
  temp-directory settings, and Windows `SystemRoot` when applicable.
  Credentials, HOME, NODE_OPTIONS, and NODE_PATH are not inherited. The
  permission probe uses the same clean environment. The parent CLI still
  has its normal environment; this is not isolation of that parent process.
- The existing parent loader timeout remains the outer termination limit:
  30 seconds for metadata and five minutes for run/verify. Interpreter
  interrupts cannot preempt a synchronous host SDK operation; its existing
  host limits still matter.

## Enforced byte and output budgets

Explanations remain supported. Limits reject excessive work/output; there is
no content filter that claims to make arbitrary instructions safe for an agent.
`src/doctor-limits.ts` owns the fixed policy. JSON text limits count UTF-8 bytes.

| Surface | Limit |
| --- | --- |
| WASM linear memory, per loader instance | 128 MiB |
| Doctor or fixture module source | 4 MiB each, before static scanning/loading |
| Explicit SDK file read | 8 MiB each, bounded through a file descriptor |
| Analysis config | 1 MiB; symlink configs refused |
| Exported metadata / fixtures | 1 MiB / 8 MiB; at most 1,000 authored fixtures |
| SDK request | 1 MiB each; 16 MiB per file, 64 MiB per evaluation |
| SDK response | 32 MiB each; 128 MiB per file, 1 GiB per evaluation |
| SDK operations | 50,000 per file, 1,000,000 per evaluation; each batch item counts |
| Semantic batch | 128 operations for one authorized file |
| Finding/narrowing submissions | 10,000 or 4 MiB total across the loader, including verification |
| Guest failure diagnostics | 8 KiB each |
| Parent stdout / stderr | 16 MiB / 1 MiB total per loader |
| Parent host-channel requests | 1 MiB per frame, 64 MiB total per loader |
| Parent host-channel responses | 32 MiB per frame, 1 GiB total per loader |

SDK/output budget failures remain failures even when guest code catches the
exception. Verification reports failed rows; it cannot turn discarded output
into a passing scan. The parent kills a child that exceeds a transport budget,
discards partial frames, and reports an explicit failure. Parent transport and
final-frame limits, guest memory, environment, and SDK limits apply to every
runner invocation. Bounded console diagnostics go only to stderr.

The `.env` regression suite uses only synthetic markers. It covers direct and
masked SDK reads, analysis, `.env.local`/`.env.production`/nested `.env`, a source
symlink alias, direct `process.env`, guest constructors, and inherited Node
startup hooks. An additional test reproduced a config-symlink leak: a JSON
parse error quoted `.env` contents. The runner refuses symlink configs,
and config parse errors never quote file contents.

These limits do **not** cap total Node RSS or all parent analysis allocations.
WASM-to-host copies, JSON serialization, parsers, source inventories, and host
analysis can allocate before response-size checks. Host-process memory limits,
race-resistant filesystem authorization, and parent workload isolation remain
separate work. Secrets deliberately present in authorized source remain readable.

## Evidence and limits

Local baseline: commit `1711d819`, macOS arm64. The suite compares
all six bundled Doctors' metadata, sample-app findings, semantic reports,
and certification rows against the captured original-path results. It requires no skipped
certification cases and checks the known fixture expectations independently
of the comparison.

The six certification counts are: async 80, convex 106, deepgram 48,
effect-v4-kitlangton 56, openrouter 24, slop 56 — **370 total**.

Validation before removing the opt-in, on macOS arm64:

- All 48 QuickJS tests passed on Node 22.22.2 and 26.5.0 (the latter as part
  of the full suite), with no failures or skips.
- The full regression suite passed all 1,140 tests on Node 26.5.0, with no
  failures or skips.
- The opt-in CLI run of the async Doctor against `fixtures/sample-app`
  completed with valid JSON output and no crashed Doctors.

On Node 22.22.2 the synthetic baseline can read outside the target and send
the marker to localhost. On Node 26.5.0 the baseline can still read outside
the target, but Node denies the network attempt. With QuickJS, the identical
Doctor fails because `process` is absent and the listener receives no
connection. Separate probes cover guest constructor paths, imports,
traversal, symlinks, `.env` reads, metadata/fixture execution, getters,
JSON-global mutation, loop/job exhaustion, memory exhaustion, oversized
requests, and failed initialization.

## Earlier default-runner validation

These results precede the [batching and clock follow-up](evidence/resource-limits/batched-analysis.md).

The full regression suite passed **1,142 tests**, with no failures or skips, on
Node 26.5.0 using `node --test --test-concurrency=4` (now the normal test command).
Unbounded test-file concurrency multiplied child processes and made the largest
Convex case exceed its deadline. Four test files at a time preserve the assertions
and fixed runtime limits; the scaling harness's outer watchdog is 45 seconds so
it can observe the runner's 30-second policy rather than kill it prematurely.
The same large case passed in isolation. Large scans can still time out under
heavy machine load; throughput validation remains release work.

The targeted loader and security suite passed 65 tests on Node 26.5.0. The
52 security tests also passed on Node 22.22.2, with no failures or skips.
The full-suite scaling case exposed that a legitimate 1,000-assignment Convex
analysis exceeded the initial ten-second deadline. The fixed default is now
30 seconds per evaluation at that stage, including synchronous SDK time.
The current runner excludes dispatched SDK work and waiting; callers may still
lower the guest allowance but cannot exceed 30 seconds. Current work ceilings
are listed above.
Both use the default runner with no opt-in. Regression cases also set the obsolete
flag to `0`, `false`, and `1` and confirm it cannot select Node execution.
The six bundled Doctors preserve all 370 certification rows and captured outputs.

Default CLI smoke scans succeeded on Node 20.20.1 with analysis available.
Node 18.17.1 ran without crashed Doctors but reported analysis unavailable; this
is not full compatibility evidence for the advertised Node >=18 range.

## Cleanup investigation and local fix

The cleanup failure was a binding bug triggered by WASM memory growth, not
inherently by interruption. A finite promise job allocating 150,000 objects
returned the right number and then failed `JS_FreeRuntime` with
`list_empty(&rt->gc_obj_list)`, without any SDK or host callbacks. Instrumenting
the installed 0.32.0 binding showed a detached context-pointer view and two
contexts where there should be one. Refreshing that view kept one context and
allowed clean disposal.

`src/quickjs-memory-compat.ts` installs a per-runtime correction: read the job
context out-pointer from the current WASM buffer after growth. It neither
drains guest jobs during cleanup nor suppresses the assertion. This addresses
the path in [upstream issue #240](https://github.com/justjake/quickjs-emscripten/issues/240).
[Upstream PR #248](https://github.com/justjake/quickjs-emscripten/pull/248)
addresses this and other detached-view sites; it was still open when checked,
and npm's latest release was 0.32.0. Our scoped adapter uses private internals;
keep the dependency pinned and replace it with a verified upstream fix or a
reviewed, reproducibly maintained patch before a security-supported release.

Regression coverage includes large resolving/rejecting jobs at different
allocation sizes, repeated runtime creation on the same WASM instance, a
successful large Doctor job, the original deadline-limited flood, and a verify
run that reaches a healthy fixture after the flood fails. Resource-refusal
tests now explicitly reject cleanup assertions. Unexpected disposal failures
still disable the loader's WASM instance and cannot become passing results.

To run just the original regression:

```sh
npm run build
node --test --test-name-pattern='job flood' test/quickjs-prototype.test.mjs
```

## Remaining release work

The default is now QuickJS. These are release gates, not completed audit work. No separate
sandbox implementation per Doctor is needed: the runner is the shared boundary.
OS-specific validation is still necessary.

1. **Host resource ceilings.** Guest memory and output budgets above are now
   implemented. The hard WASM maximum addresses the ineffective allocation
   accounting in [upstream issue #271](https://github.com/justjake/quickjs-emscripten/issues/271).
   Source/AST admission, serialization preflight, bounded caches, and supervised
   host execution are implemented locally. Native parser allocation and total
   process-tree memory still need enforcement; these checks are not an RSS guarantee.
2. **Host boundary review and adversarial tests.** Validate every SDK request
   and all metadata, findings, fixtures, and output before use. Authorize files
   consistently across read/search/analysis, with a source snapshot or a
   race-resistant read design; test symlinks, Windows junctions/case/path forms,
   generated/test scope, and source changes. Restrict verify authority to its
   exact fixture directories. The child environment is scrubbed now; reduce
   broad host reads. The unnecessary worker permission is now removed.
3. **Reliable termination.** Analysis/search now executes in a separate worker
   with an external 30-second operation deadline. Native search has a 30-second
   timeout and 32-MiB output cap. Validate Windows descendant cleanup, abrupt
   supervisor death, and the full supported platform matrix. Guest execution now
   excludes dispatched SDK waits, with bounded per-file and whole-scan work.
4. **Portable packaging and compatibility.** Run the isolation suite and all
   370 bundled certification cases on macOS, Linux, and Windows, including
   install-from-tarball and WASM asset loading. The package currently advertises
   Node >=18, while the initial prototype was checked on 22 and 26; test the
   supported matrix or explicitly revise it. Measure end-to-end cold start,
   peak memory, and large-repository/cohort throughput. Preserve or explicitly
   migrate the limited URL API and fresh-per-fixture module semantics.
5. **Review and release policy.** Independently review the interpreter binding
   patch, SDK bridge, filesystem authorization, and host parsers. Accompany the
   local implementation with a documented security support policy and versioned
   result behavior. The switch and Node fallback have been removed; README,
   CONTEXT, and authoring guidance now describe the QuickJS contract.

Recommended next implementation: cross-platform CI, the SDK/filesystem boundary
review, and broader host-workload calibration. Audit gaps do not justify retaining the
known-bypass Node path as the default.

Additional limits on any security claim:

- The parent retains its environment; the loader retains broad read permission
  and verify temp-directory write authority despite its scrubbed environment.
  The interpreter does not OS-isolate a compromised host or WASM runtime.
- The source inventory is an allowlist of paths, not an immutable snapshot or
  secret detector. Secrets in authorized source can still appear in findings;
  execution isolation does not prove findings honest or safe to act on.
- The binding project's documentation says it has not been security audited.
  Passing our tests is bounded evidence, not a proof of confinement.

References: [QuickJS bindings](https://github.com/justjake/quickjs-emscripten),
[custom WASM memory](https://github.com/justjake/quickjs-emscripten/blob/main/doc/quickjs-emscripten-core/interfaces/CustomizeVariantOptions.md#wasmmemory),
[WebAssembly security model](https://webassembly.org/docs/security/).

Current work accounting and whole-project syntax traversal are described in
[bounded batches and guest time](evidence/resource-limits/batched-analysis.md).
