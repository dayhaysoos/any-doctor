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

These commands use the same runner on every platform. Local test results below
are from macOS arm64; what CI established for Linux and Windows is under
[Cross-platform validation](#cross-platform-validation-2026-12-06). The integration suite exercises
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
  `ctx.files.list` refuses an extension outside the source set instead of
  answering with an empty list.
- One module, `src/source-authorization.ts`, holds that rule. Every SDK
  operation a guest can call declares how it touches files (names one,
  returns file names, returns matches, reports on one); an operation added to
  `DoctorCtx` without a declaration does not compile. The QuickJS bridge only
  transports calls and meters budgets.
- Findings and metadata are decoded by the Doctor contract before use. A
  wrongly typed field, such as a severity outside error, warning and info,
  stops the doctor with a message naming the field.
- Structural search answers only TypeScript and JavaScript queries, and the
  guest receives only matches located in source inventory files. The search
  engine always runs with the configuration shipped in `engine/sgconfig.yml`;
  it never discovers a scanned repository's `sgconfig.yml`.
- Guest console output and every string in a result frame have terminal
  control characters removed by the runner before any caller renders them.
  Decision records read from the target's `.any-doctor/decisions.local.json`
  get the same treatment when they are loaded.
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

## Boundary review (2026-12-06)

An adversarial read of the sandbox bridge, loader, runner transport, SDK,
search host, engine invocation, analysis host, supervisor, worker and fixture
seeding, followed by synthetic hostile doctors run through the real runner.
Local working tree on macOS arm64. This is one reviewer's bounded pass, not an
audit, and it does not extend any claim to Windows or Linux.

Six defects were found and fixed. The first three came from the adversarial
pass; the next two came from a structural review of the same code later the
same day, and the fourth corrects a claim the first pass made too broadly. The
sixth came from timing the static capability scan, which the first pass had
listed as not reviewed. Each has a regression test that failed on the previous
build (`test/quickjs-boundary.test.mjs`, `test/finding-state.test.mjs` for the
fifth and `test/capabilities.test.mjs` for the sixth).

1. **Structural search read outside the source inventory.** `ctx.search`
   accepted any ast-grep language and returned every match the engine found.
   A synthetic doctor read JSON, YAML, shell, `*.env` and `.tfvars` files, and
   TypeScript under `node_modules`. Hidden files such as `.env` and symlinks
   were not reachable. The host now answers only TypeScript and JavaScript,
   and the bridge returns only matches in inventory files.
2. **A scanned repository could configure the search engine.** ast-grep
   discovers `sgconfig.yml` from the working directory upward, and that file
   can name a native library to load as a custom language. Running a doctor
   that uses `ctx.search` from inside such a repository loaded and executed the
   library in the analysis worker, outside QuickJS. A synthetic library that
   wrote a marker file confirmed it. This predates the QuickJS work and is
   present in 0.2.1. Every engine invocation now passes the shipped
   `engine/sgconfig.yml`; if that file is missing, search fails.
3. **Terminal control sequences reached the terminal.** Plain-text output
   printed doctor descriptions, finding messages and crash diagnostics
   unchanged, so a doctor could retitle, clear or rewrite terminal output. The
   runner now removes C0 and C1 controls (keeping line feed and tab), line and
   paragraph separators and bidirectional overrides from loader diagnostics and
   from every string and key in a result frame.
4. **Wrongly typed finding and check fields reached the report.** Only the
   top-level `id`, `description` and `severity` of metadata, and a finding's
   file and line, were checked. A finding or check with a severity outside
   error, warning and info printed "Score: NaN / 100" and a heading of
   "undefined", and non-string rules and messages were rendered as given. The
   Doctor contract now decodes findings and metadata, and the doctor fails
   with the field named.
5. **Decision records could write to the terminal.** Records in
   `.any-doctor/decisions.local.json` sit inside the scanned target, and
   `any-doctor decisions` and the report printed their reason, check, file and
   actor unchanged. A planted file set the terminal title and erased a line.
   The same control-character rule now applies when the file is loaded. This
   path does not involve a doctor or QuickJS.
6. **A doctor file could stall the CLI before the sandbox started.** The
   static capability scan runs in the CLI process on the doctor's source,
   outside every doctor time budget. Two of its patterns rescanned the rest of
   a line from every `import`, `export` or `fs.open(` on it, so the time grew
   with the square of the line length: one 200 KB line took 6.9 seconds and one
   800 KB line had not finished after 45 seconds, both inside the 4 MiB source
   limit (Node 26.5.0, macOS arm64). Separately, the capability line that
   `any-doctor verify` prints read the file with no size limit, and a 200 MiB
   file ended the scan with a fatal V8 error. The import rule is now two
   passes over the line, and that read uses the runner's 4 MiB bounded read; a
   file it cannot scan is reported as not scanned instead of clean. The 25
   hostile source shapes in the test, each 4 MiB, now scan in about 7 seconds
   in total. The second slow pattern was meant to flag `fs.open(path, "w")`
   and could never match, because it ran on text whose string quotes had
   already been blanked; it was removed, so the scan does not flag `fs.open`
   in write mode, as before. The impact was a hang or crash of the CLI, not a
   read, a write or code execution.

Probed without finding a defect:

- Twelve non-inventory path forms (traversal, absolute, case change, embedded
  NUL, doubled separators, a symlinked file and directory, `node_modules`, a
  JSON file, `.env`) through read, masked read, calls, structures and report.
- Roughly 950 malformed calls across the analysis, recipe, file and
  search methods, including prototype-named keys and deep nesting. The host
  kept answering ordinary requests afterwards.
- Fixture seed paths stay inside the verification sandbox.
- Cross-file analysis resolves modules and `tsconfig.json` only through the
  captured inventory, so a fixture cannot point it at outside files.
- A wrongly typed top-level `id`, `description` or `severity` in metadata
  produces a typed doctor failure. (Other fields did not; see defect 4.)

Structural changes made with these fixes, with no intended change in what a
well-formed doctor observes except the `ctx.files.list` refusal above:

- Source authorization is one module with tests at its own interface
  (`test/source-authorization.test.mjs`); previously it was inline conditions
  in the QuickJS bridge that a new SDK method could miss.
- The engine module returns matches in the contract's shape with
  root-relative, forward-slash paths. The SDK and search host no longer
  translate ast-grep output, and paths are normalized in one place.
- Limit failures are constructed by two classes and recognized by one pair of
  functions in `src/host-limits.ts`; four modules previously matched on message
  wording. Limit numbers that were written inline now sit in `DOCTOR_LIMITS`
  and `HOST_LIMITS` with unchanged values.

Not covered by this review:

- Windows and Linux at the time of this review. They were exercised in CI
  afterwards; see [Cross-platform validation](#cross-platform-validation-2026-12-06).
- Files changed during a scan by another process with write access.
- Memory safety of ast-grep, oxc-parser and the QuickJS WASM build.
- The semantic query evaluators and recipes were exercised with malformed
  input, not read line by line.
- The static capability scan beyond a line-based tripwire. After defect 6 its
  rules were probed with 47 direct violations and 19 innocent lookalikes, and
  it now also flags a bare `require(`, `process.getBuiltinModule`, `binding`
  and `dlopen`, import declarations split across lines, `EventSource` and
  `sendBeacon`, and notes `eval` and `new Function`. It still cannot see an
  aliased global (`const f = fetch`), computed member access, anything built
  from a string, or `fs.open` in write mode.
  A later change stopped it refusing two kinds of innocent doctor. Module
  names are now read as code: the keyword (`from`, `import`, `require(`,
  `getBuiltinModule(`) must be outside every comment, string and regex
  literal, and code inside a template's `${...}` counts as code. A doctor may
  therefore quote an import statement in a message or search for
  `require("child_process")`. The older reading, where such text counts
  wherever it sits, still applies to any file that mentions `eval`,
  `Function` or `constructor` anywhere, because those are how a string
  becomes a program. A file that assembles one of those names at run time is
  no longer flagged for the module text in its strings; QuickJS stops it. A
  call to `exec`, `spawn`, `fork` or a sibling is not flagged when the file
  declares a function under that name, which a doctor could use to hide a
  call it reached through an alias. The same probe then flagged 29 of the 47
  violations, as before, and 1 of the 19 lookalikes, down from 3: a member
  call named `fetch` is still refused, because `anything.fetch(` is also how
  an aliased global is called. The scan uses no parser: it runs in the CLI
  process on text the doctor's author controls, and a parser there is a
  larger thing to keep bounded than one linear pass.
  Its patterns stay linear by construction and by the shapes in the test, not
  by a regex engine that guarantees it. It is not the hostile-code boundary.
- Host-side search and analysis check that a file is inside the target root,
  not that it is a source inventory entry. Inventory membership is enforced
  once, in source authorization, before a request leaves the loader.

Validation after all six fixes and the structural changes: the full suite
passed 1,187 tests on Node 26.5.0 with no failures or skips. The
`test:security` set (80 tests, including the capability scan tests) passed on
Node 22.22.2; on Node 20.20.1, 79 passed and one was skipped because that
runtime lacks `--permission`. A wider set of 145 security, host-resource and
touched-module tests passed on Node 22.22.2 and 20.20.1 after the first five
fixes and was not re-run after the sixth. Before the fourth and fifth fixes,
12 of the 70 security and host-resource tests failed on Node 18.17.1 because
analysis is unavailable there; Node 18 was not re-run, and the advertised
`>=18` range is not supported by this evidence. The range was revised
afterwards.

## Cross-platform validation (2026-12-06)

CI (`.github/workflows/ci.yml`) runs the full suite on GitHub-hosted runners.
All of these jobs passed on the same commit:

- Linux x64, Windows x64 and macOS arm64, each with Node 20.19.0, 22.13.0, 24
  and 26: the two declared minimums and the newest release of each later line.
- Linux arm64 with Node 22.13.0 and 24, and Windows arm64 with Node 24.
- Alpine Linux (musl) with Node 22 and 24, which runs the package check only;
  see [musl Linux](#musl-linux) below.

This is a test suite passing on shared runners. It is not an audit of any
platform, and it says nothing about platforms or versions outside that matrix.

| Platform | Passed of 1,199 | Skipped |
|---|---|---|
| macOS arm64, every Node version | 1,199 | 0 |
| Linux x64 and arm64, every Node version | 1,196 | 3 |
| Windows x64 and arm64, every Node version | 1,195 | 4 |

Skipped, and therefore not validated there:

- The two terminal dashboard tests need macOS `expect(1)`; they run on macOS
  only.
- On Linux, the test that spells the target in another case. Its file system
  distinguishes case, so there is nothing to show.
- On Windows, the supervisor deadline test (it suspends the worker with a
  signal Windows does not have) and the unreadable decisions file test (`chmod`
  cannot remove read permission there).

Every job also runs the package check (`npm run test:package`,
`dev/packed-install.mjs`): it packs the tarball, installs it into an empty
project, and uses the installed command to verify a doctor that needs
ast-grep, scan a file that needs the analysis provider, and run a doctor that
evades the static scan and must be stopped by QuickJS. It then removes the
search engine from a second install and requires a doctor that searches to be
reported as stopped, with the scan marked partial.

The supported Node range is `^20.19.0 || ^22.13.0 || >=24`, the intersection
of the runtime dependencies' declared ranges, and the CLI refuses to start
outside it. On Node 18 the parser behind `ctx.analysis` does not load. Node 20
names the host permission model `--experimental-permission`; the runner now
uses whichever name the runtime accepts, so every supported line has that
layer, and a test starts a real child with the runner's flags to show a scan
can only read.

### Defects found by running elsewhere

All fixed. The first Windows run failed 107 of 943 tests in its Node 24 job.

1. **A junction out of the target was followed on Windows with Node 20.** The
   source inventory skipped an entry its directory listing called a symbolic
   link. Node 20 lists a Windows directory junction as a plain directory, so
   files outside the target became source inventory entries; Node 22 and later
   list it as a link. A directory is now confirmed with `lstat` before the
   walk descends. Found by `test/path-forms.test.mjs`, which failed only on
   that job. Windows was not available locally, so the fix is confirmed by CI.
2. **Cross-file analysis was wrong on Windows.** Module and file identities
   were built with `path.relative`, which answers with backslashes there, and
   compared with source inventory entries, which use forward slashes. Imports
   did not resolve, so a doctor that asks who consumes an export got wrong
   answers, and the shared analysis worker returned file names in two
   spellings. One helper now makes every relative identity.
3. **Host containment compared a resolved root with an unresolved base.**
   Production passes a resolved base, so this was reachable only with a base
   written in another form.
4. **`--base` refused a target inside the repository** when its path used an
   8.3 short name, as the Windows temp directory often does. Both sides are
   now canonicalized through the operating system.
5. **Child processes held the caller's working directory.** The loader, the
   analysis worker and the `taskkill` helper that ends the worker started in
   it, and on Windows a directory in use cannot be removed or renamed. They now
   start in the package directory, and closing the supervisor waits for
   `taskkill`.
6. **A legitimate doctor could be killed for "pipelined host request".** The
   transport released its slot in the flush callback of the previous response
   and refused any request that arrived before that callback. The loader can
   hold the whole response and ask again first; the platform does not fix the
   order of those two events. Seen once, on Windows, for one bundled doctor.
   One complete request may now wait for the flush; a second is still refused
   (`test/quickjs-limits.test.mjs`).
7. **The engine fallback ran an unrelated program on Linux.** Without the
   bundled binary the engine tried `ast-grep` and then its old name `sg`. The
   analysis worker has no `PATH`, so both were looked up in the system's
   default directories, where `sg` is a shadow-utils command; the doctor
   reported that command's usage error. Only `ast-grep` is tried now.
8. **The package could not be installed on musl Linux**, as described below.
9. **The Convex doctor did quadratic work.** At every call it recomputed the
   possible origins of the call's target, walking every write to that binding,
   and for every call on a callback parameter it re-scanned all calls in the
   file. The largest row of its scaling test (1,000 chained reassignments in a
   49 KB file) took 13.4 seconds of guest execution on the reference machine
   and more than the fixed 30-second allowance on CI runners. Both answers are
   now computed once; the row takes 1.3 seconds, and the test requires every
   row to complete on every runner.

### Path forms

`test/path-forms.test.mjs` runs three cases through the real runner. A
directory link out of the target (a junction on Windows) exposes nothing
through list, read, search or analysis. A file is authorized under its exact
name, so `ENTRY.TS` is refused where the inventory holds `entry.ts`, on file
systems that ignore case too. A target spelled in another case scans the same
files under their real names. A probe on macOS also showed that a directory
named `Node_Modules` is scanned as source where the file system ignores case;
only the exact name `node_modules` is excluded. That is extra input, not an
escape, and it is left as it is.

### musl Linux

ast-grep publishes no musl binary, and its install script fails there, which
failed the install of any-doctor. `@ast-grep/cli` is now an optional
dependency, so the install succeeds without it. Alpine's own ast-grep package
was 0.28.1 when tested, which lacks the `--config` option every query passes
(the option that stops a scanned repository configuring the engine), so
structural search does not work on Alpine today. CI checks exactly this much
on musl, through the package check: the tarball installs, a doctor that uses
analysis reports its finding, the sandbox stops an escape attempt, and a
doctor that searches stops with the reason, once with no ast-grep and once
with Alpine's old one. The test suite itself does not run on musl, because
most of it needs the search engine. With no bundled binary the engine looks
for an ast-grep installed system-wide, in the operating system's default
program directories only; whether a current ast-grep built for musl works
there is untested.

### Memory observed on CI runners

`dev/resource-limits/sample-scan.mjs` runs every bundled doctor over a copy of
this repository's `src/` (55 files) through the CLI at the default
concurrency and samples the resident memory of the whole process tree about
ten times a second. The same 12 findings came back on every platform. These
are single observations of one workload, taken with Node 24.22.3 on shared
runners; they are not limits, sampling can miss a short peak, and the Windows
figure is working set, which is not the same quantity as resident set size.

| Runner | Peak sampled memory, larger of two runs |
|---|---|
| Linux x64 | 1,342 MiB |
| Linux arm64 | 1,234 MiB |
| macOS arm64 | 1,209 MiB |
| Windows x64 | 1,050 MiB |
| Windows arm64 | 1,037 MiB |

The careful measurements in `docs/evidence/resource-limits` are still macOS
only, and no platform has an enforced total-memory ceiling.

### Still not validated

Cleanup of ast-grep when the supervisor itself dies abruptly on Windows or
Linux, structural search on musl, Windows volume mount points and other
reparse points that are not junctions or symlinks, and any 32-bit runner.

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
   and all metadata, findings, fixtures, and output before use. Read, search
   and analysis now share the source inventory authorization; add a source snapshot or a
   race-resistant read design; symlinks, Windows junctions and case-different
   names are now tested; test generated/test scope and source changes. Restrict verify authority to its
   exact fixture directories. The child environment is scrubbed now; reduce
   broad host reads. The unnecessary worker permission is now removed.
3. **Reliable termination.** Analysis/search now executes in a separate worker
   with an external 30-second operation deadline. Native search has a 30-second
   timeout and 32-MiB output cap. Validate Windows descendant cleanup, abrupt
   supervisor death, and the full supported platform matrix. Guest execution now
   excludes dispatched SDK waits, with bounded per-file and whole-scan work.
4. **Portable packaging and compatibility.** The full suite, including the
   isolation tests and bundled certification cases, now runs in CI on macOS,
   Linux and Windows across the revised Node range (see Cross-platform
   validation), and every job installs the packed tarball and scans with it.
   Measure end-to-end cold start,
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
