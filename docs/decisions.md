# Decision log

Append-only. Each entry: context → decision → consequences. New sessions
should read this file first and *not* relitigate closed decisions.

Later entries may explicitly supersede earlier ones. D29 and
[vision.md](vision.md) describe the current direction; the
[feature map](features.md) separates implementation from plans. Historical
experiments and open questions below are not automatically current tasks.

**Security supersession (2026-10-18):** D17's Node import guard, deleted globals,
open filesystem reads, and probe-gated enforcement describe the former runner.
`process.getBuiltinModule()` bypassed that design. References to that guard in
later historical entries (including D26) are also historical. The current
working-tree contract is mandatory QuickJS/WASM with validated SDK capabilities,
authorized source inventory, a scrubbed child environment, and no Node fallback;
see [the runner boundary](quickjs-prototype.md) for implemented limits and
unresolved host-resource constraints. This supersedes the old enforcement and
threat-model guidance, not the preserved historical record, and is not a release
or security-certification claim. Maintainer standards live in
[the root AGENTS.md](../AGENTS.md).

---

## D1 — Open source tool, not a startup

**Date:** 2026-08-28

**Context:** Idea emerged from studying React Doctor. Explicitly not pursuing
as a venture.

**Decision:** Build as an OSS project. Optimize for usefulness, trust, and a
compelling demo — not defensibility. Crowded space is validation, not threat.

**Consequences:** No moat engineering. Prioritize boring stable artifacts over
platform ambitions. The launch content (measured precision/recall) doubles as
marketing.

---

## D2 — Agent-native architecture: harness + skill, no shipped LLM

**Date:** 2026-08-28

**Context:** A standalone CLI calling an LLM API means key management, cost,
model churn, and we'd be maintaining an AI pipeline nights-and-weekends. The
alternative: the user's own agent does generation.

**Decision:** The OSS artifact is a rule format + fixture harness + skill file
(+ thin CLI). Agents (Claude Code, Cursor, Codex) generate rules into the
format. CI runs saved rules with zero inference.

**Consequences:** Small stable core to maintain. Generation quality depends on
the user's agent, which keeps improving for free. v1 could literally be a
skill + harness. Downside: generation UX varies by agent; acceptable for OSS.

---

## D3 — ast-grep as v1 executor; YAML artifacts

**Date:** 2026-08-28

**Context:** Chosen over building on oxc/oxlint. Three sub-decisions were
conflated and separated: (1) artifact format the LLM emits, (2) analysis power
needed, (3) API stability.

**Decision:** Generated rules are **ast-grep YAML** (declarative: pattern +
constraints + relational ops), with `ast-grep test` snapshot fixtures. JS
visitors are an escape hatch, not the default.

**Rationale:** Constrained artifacts generate more reliably (fewer degrees of
freedom = fewer ways to be subtly wrong); auditable at a glance in a PR;
data-can't-execute (a generated YAML file can't phone home — a generated JS
plugin is a small supply-chain incident in a stranger's repo); native test
harness gives us the fixture story free; stable format for years vs oxlint's
fast-moving JS plugin API; multi-language headroom via tree-sitter.

**Accepted ceiling:** no scope/symbol/import resolution → `const run =
Effect.runPromise; run(...)` defeats patterns. Rules document this (see D7).

---

## D4 — oxlint/oxc reserved as future *semantic tier*; no abstraction now

**Date:** 2026-08-28

**Context:** React Doctor's architecture (shared `core`, both eslint-plugin
and oxlint-plugin adapters) proves the multi-executor endgame. oxc semantic
analysis (scope, symbols, CFG, type-aware via tsgolint) covers ast-grep's
ceiling.

**Decision:** Do not build an executor abstraction, an oxlint tier, or an SDK
now. A future rule manifest may declare `executor: ast-grep | oxlint` with a
shared fixture format — but only when evidence demands it.

**Evidence that triggers D4:** the kill test's false-negative log shows alias
/import-sensitivity causing systematic misses on real conventions.

**Explicitly rejected:** hand-rolling a custom engine on oxc internals
(React Doctor's path — funded team, full-time, months).

---

## D5 — Fixtures ship with every rule; the fixtures ARE the product

**Date:** 2026-08-28

**Context:** The hard failure mode of LLM-generated rules is not bad code —
it's *good code for a neighboring spec* ("inside an Effect workflow" is
ambiguous between two human experts).

**Decision:** Every rule must ship with positive + negative fixtures
executable by `ast-grep test`. The authoring loop is: generate → run against
real code → model adjudicates candidate findings → disagreements crystallize
into fixtures → CI runs the pure rule.

**Consequences:** Model-level precision at authoring time; determinism and
zero inference in CI. The fixtures make saved rules maintainable and give the
repair loop grounding.

---

## D6 — Evidence-first sequencing; Wayfinder deferred

**Date:** 2026-08-28

**Context:** Toolbox includes Matt Pocock skills (wayfinder, to-spec,
prototype). Wayfinder is for work too big for one session, wrapped in fog.

**Decision:** Run the [kill test](kill-test.md) first (prototype-shaped:
throwaway code answering a question). Only then `to-spec` into a real spec.
Wayfinder earns its place later if scope grows (language #2, semantic tier) —
the fog will exist then.

---

## D7 — Rule honesty: declared analysis level and blind spots

**Date:** 2026-08-28

**Context:** Trust in generated rules requires knowing what they *can't* see.

**Decision:** Every rule carries metadata declaring its analysis level —
`syntactic` (pattern), `relational` (within-file structure), `multi-file`
(import/path-aware) — and known blind spots ("syntactic rule; may miss
aliased imports"). Reported alongside findings.

---

## D8 — CLI generation delegates to the user's installed agent (adapter pattern)

**Date:** 2026-08-28

**Context:** The desired UX is "an LLM produces rules on the fly" via a CLI.
Cloudflare Code Mode was raised again as the substrate. The pattern (an LLM
writes executable analysis) is the product's core; Cloudflare's *product* is
not required for it.

**Decision:** `any-doctor generate "<intent>"` builds a prompt from the
generation skill and delegates to whatever agent the user already has:
`claude -p`, `codex exec`, `opencode run`, or a custom command via
`--agent` / `ANY_DOCTOR_AGENT` (with `{prompt}` placeholder support). No
first-party LLM integration, no API keys, no server. After the agent returns,
the CLI **independently verifies** with `sg test` — an agent's rule is not
trusted until the deterministic harness passes it.

**Consequences:** Keyless OSS that rides the agent ecosystem; generation
quality improves with the user's agent for free. Generation UX varies by
agent. The first-shot-yield measurement (the product's core metric) requires
a working agent install at runtime.

---

## D9 — Code Mode pattern is the core; the artifact is a generated program, not YAML; the CLI report is the product (supersedes D3, amends D2/D8)

**Date:** 2026-08-28

**Context:** Nick corrected course after running react-doctor on a real repo.
The product vision: `any-doctor "<what to check>"` → the user's LLM produces
a static-analysis program (via the Code Mode *pattern*: LLM writes TypeScript
against our typed SDK — **no Cloudflare dependency**) → the CLI runs it and
renders a React-Doctor-class report (score header, category rollup,
rule-grouped findings with file:line evidence) → findings feed the LLM to
fix. The YAML rules I built optimized for auditability and lost the thread:
they were lint config, not generated analysis programs.

**Decision:**
- The generated artifact is a **`doctor(ctx)` TypeScript program** against a
  typed SDK (`ctx`: files, parse/query, symbols/imports, report builder).
  Code Mode the pattern; local execution; vendor-free.
- The **CLI report is a first-class deliverable**, matching the React Doctor
  experience (experienced first-hand on a real production repo: 253 files /
  104ms, score, categories, grouped evidence).
- BYO-agent generation (D8) unchanged. Deterministic reruns unchanged: the
  saved program re-executes with zero inference.
- YAML rules are demoted out of the product surface. The five prototype rules
  become reference intents/specs; ast-grep may remain an internal engine
  primitive behind `ctx`, never the user-facing artifact.
- Trust layer carries over: fixtures gate generated programs; the
  REPAIR-LOG lessons move into the program-generation prompt.

**Consequences:** Bigger build (SDK + isolate/subprocess sandbox + report
renderer). The falsifiable next milestone: one intent → generated program →
report on a real repo, measured against a known ground truth.

---

## D10 — YAML-era surfaces deleted, not frozen

**Date:** 2026-08-28

**Context:** The architecture review (2026-08-28) found the repo's front doors
still sold the superseded YAML direction. The grilling loop for the doctor
contract offered freeze vs delete vs rewrite; Nick rejected freezing: "we're
way too early to be locking in decisions like this — we don't need to keep
the messy stuff."

**Decision:** Deleted outright: the `generate`/`init`/`test`/`scan`/`list`
CLI commands, the YAML generation skill, the prototype rule pack (rules,
fixtures, snapshots, sgconfig), and the fake-agent dev script. Knowledge
salvaged to `docs/` (RESULTS.md, REPAIR-LOG.md, intents.md); the seeded
sample-app moved to `fixtures/sample-app`. D8's agent-adapter code is
deleted with it; generation returns (rewritten for doctor programs) once
the program-generation skill exists.

**Consequences:** The CLI is exactly two commands — `run` and `verify` —
matching what the codebase actually is. Nothing in the repo contradicts the
decision log. Regeneration of anything deleted is cheap: the decisions log
plus docs/ hold the rationale, and the kill-test learnings live in
REPAIR-LOG.md.

---

## D11 — Architecture review round 2: the contract becomes enforcement

**Date:** 2026-08-28

**Context:** Second cold audit found the pivot's promises had gaps: no
author-facing types (Q3 unimplemented), spoofable sentinel frame, verify
losing all results on one crash, seed path traversal, false-green sg parse
failures, and a repo with zero commits and no .gitignore.

**Decision:** Adopted the review's top recommendation. Implemented:
declarations + `types` entry shipped (doctor authors can now reference
real types); meta validated against the severity enum; sync `doctor()`
rejected with a clear message; unparseable sg output is a loud error,
never an empty finding set; last-sentinel-wins frame parsing; doctor
stdout forwarded to stderr; per-fixture fault isolation (a crashing
fixture is a named failing result, siblings still report); seed paths
rejected unless contained in the verify sandbox. Repo: `.gitignore`
added, real `npm install` replaces the borrowed-tsc/symlink build,
build script cross-platform, docs shipped in the tarball, `npm test`
builds first (pretest). CONTEXT.md corrected where it promised more
than the code does (isolation is by convention today; fixtures match
(file, line); determinism is per engine version). The initial commit is
deliberately left to Nick.

---

## D12 — Generation returns: skill for doctor programs, agent adapter restored

**Date:** 2026-08-29

**Context:** D10 deleted the YAML-era generation flow. Nick clarified the
deletion intent (the YAML files specifically) and greenlit restoring what
the doctor-program experience needs.

**Decision:** Restored, rewritten for the program contract: the generation
skill (`skill/any-doctor.skill.md` — contract, workflow, fixture discipline,
honesty rules, and the failure lessons from REPAIR-LOG), the
`any-doctor generate "<intent>"` command (agent adapter: claude/codex/
opencode, custom via `--agent`/`ANY_DOCTOR_AGENT`; the CLI independently
re-runs `verify` as the post-generation gate), and `dev/fake-agent.sh` for
plumbing tests without a real agent. The YAML-era fixtures and rule pack
remain retired — their role is played by `.fixtures.mjs` files.

**Consequences:** The full loop works: intent → agent writes doctor + fixtures
→ verify gate → scan. What is still unmeasured: first-shot yield with a real
agent (requires a working agent install; plumbing proven via fake agent).
D8's adapter design is hereby re-instantiated in src/cli.ts.

---

## D13 — Doctor discovery & registry UX (planned; spec in docs/features.md)

**Date:** 2026-08-29

**Context:** Nick's desired experience: `any-doctor verify` / `run` without
a doctor argument should offer a fuzzy-searchable picker; doctors created
by generate should be automatically saved in their own non-interfering
directory. Not previously documented anywhere.

**Decision:** Adopted as the next feature set after generation. The build
spec lives in `docs/features.md` (F1 no-arg fuzzy selection, F2
repo-local + user-global registry with auto-save and a non-interference
rule, F3 related batch commands). Implementation follows that file;
deviations update it in the same commit.

---

## D14 — Any Doctor equips agents; it never deploys them

**Date:** 2026-08-29 (amended 2026-09-03)

**Context:** The run menu shipped a "Hand off to an agent" item that spawned
the user's agent, and `generate` spawned the agent headlessly. Nick
corrected the model: React Doctor's actual pattern is copy-the-findings;
Any Doctor's only relationship to agents is *equipping* them — the skill
and the contract — so they can create doctors that fit the interface.

**Decision:** No Any Doctor product command ever launches an agent process.
- The run menu's handoff is now **"Copy findings for your agent"** — a
  ready-to-paste fix prompt on the clipboard (pbcopy/wl-copy/clip).
- `generate` is **prompt-only**: it plants the skill as `AGENTS.md` in the
  scope dir (agents load it natively), copies the exact generation prompt
  (skill + intent + verify command), and tells the user to run `verify`
  afterward. No spawning, no API keys, no adapter — works with any agent,
  including GUI agents that have no CLI.
- `dev/first-shot.mjs` remains the sole spawner: it is a measurement tool,
  not product.
- Deleted: `src/agents.ts`, the agent adapter, and registration-on-generate
  (discovery scans directories; the index is an optional cache).

**Consequences:** `generate` is instant and free. Generation quality now
depends on the skill + the user's agent in the user's own session, which is
exactly the surface we maintain. The first-shot measurement runs in the
user's environment by design.

---

## D15 — The npx experience: findings first, creation separate

**Date:** 2026-09-05

**Context:** React Doctor's traction lesson: `npx react-doctor@latest` gives
findings in under a minute — no install, no account, no key. Any Doctor's
cold start inverted that: author doctors first, run later. Nick rethought
the onboarding with two constraints: no intent routing and no AI-orchestrated
creation ("weird territory"), and creation must not live inside the running
experience.

**Decision:**
- `npx any-doctor` with no arguments **runs** instead of printing usage:
  bundled doctors are discovered, the picker appears, findings follow.
  (`help` still prints usage.)
- **Bundled scope:** a small, curated first-party doctor pack ships inside
  the package. Read-only, lowest priority — repo-local wins collisions,
  then user-global, then bundled. No network at run time.
- **`init` means adoption, not creation:** copies the bundled pack into
  `./doctors/` (skipping existing files) so a team can edit, prune, and
  commit it. Bundled is a starting point, not a dependency.
- **`create "<intent>"`** is the creation path — today's prompt-only
  `generate`, renamed to plainer English; `generate` remains as a hidden
  alias. D14's posture is unchanged: no spawning, no keys, the user pastes
  the prompt into their own agent.
- **Explicitly rejected:** intent routing (matching free-text intents to
  doctors) and any in-CLI agent orchestration or model integration.

**Consequences:** The run experience stays pure — select a doctor, see
findings; nothing pitches AI at a user who hasn't bought in yet. Creation is
advertised only where curiosity peaks: one dim next-steps line after an
interactive session, a mention in `init`'s output, and the usage text.
`run`/`verify` never touch a model (unchanged). Build order: bundled scope →
no-args-runs → `init` + `create` rename.

**Amendment (2026-09-05, post-D16):** Lived experience corrected the flow:
with the check tree, the dashboard is itself the selection surface, and a
doctor picker in front of it is friction — the worst doctor lands one enter
deep instead of on screen. Bare `run` (and the future no-arg npx entry) now
aggregates every discovered doctor straight into the tree dashboard, no
picker: doctor rows (worst-severity-first, counts, collapsible) → check
rows → instances. The picker remains only for `verify`, where choosing one
doctor to gate is the actual job.

**Amendment (2026-09-08):** The pack outgrew the no-picker flow — nine
bundled doctors (and growing) overwhelmed the cold start more than a
menu would have. Bare interactive runs now open a cohort selector
first, and selection is opt-in: nothing is pre-selected, so narrowing
to one doctor is one space instead of nine deselects. Space toggles the
row under the cursor, `a` toggles every row the filter shows (the
run-everything gesture), an empty selection refuses to run (notice,
stays), and esc cancels before anything executes. --all,
ANY_DOCTOR_HEADLESS, and non-TTY never see a prompt; the tree
dashboard remains what follows.

**Amendment (2026-09-07):** The bundled scope landed. The pack resolves
from the package's own `doctors/` (a sibling of `bin/` wherever the
package is installed — repo dev, node_modules, or the npx cache), joins
discovery after user-global, and dedupes when it IS the repo dir
(running inside this repo). Bare `npx any-doctor` with no arguments now
runs (build-order item 2): every discovered doctor, straight to the
report/tree; `help` remains the usage door. Remaining from the build
order: `init` + the `create` rename.

---

## D16 — The doctor experience: category doctors and the check tree

**Date:** 2026-09-05

**Context:** Nick's product direction: a doctor should own a whole
category a team cares about ("the async doctor"), not one narrow pattern.
Opening it shows the *types* of issues as first-class things to select;
drilling into a type shows where it bites. The contract already allowed
this (DoctorMeta.checks, finding.rule, the Check glossary term) — the
pilots just never used it, and the dashboard had no check-level
navigation.

**Decision:**
- **Flagship:** `doctors/async-doctor.mjs` consolidates fetch-without-
  AbortSignal, unawaited async map, and uncleared setTimeout-in-effect
  as three checks with merged fixtures (15/15 green). The three
  single-pattern originals are deleted.
- **Dashboard tree:** multi-check doctors render doctor → check →
  instance. Check rows show glyph, description, and instance count;
  enter (or →) expands, ← collapses; enter on an instance copies its
  scoped context as before. Check rows carry a check-level detail pane
  (why/impact/fix/blast radius). Single-check doctors render exactly as
  before — no tree, no behavior change.
- **Severity-first, after React Doctor's research:** checks sort errors
  before warnings before info (count descending within a band); error
  checks are expanded on entry ("errors always show"); warning/info
  checks start collapsed. An expanded check shows its first 50 instances
  plus a "… and N more — fix a few and re-scan" affordance — the re-scan
  loop is the pagination, not in-session paging.
- **Keys:** the feed decodes →/← as their own keys alongside ↑/↓.

**Consequences:** The picker lists categories, not fragments; one spawn
covers a whole concern. The dashboard triages: highest severity on
screen at entry, categories summarized, instances one enter away.

---

## D17 — Confinement: layered runtime enforcement, not a sandbox claim

**Date:** 2026-09-05

**Context:** Doctors are agent-authored programs executed against a repo.
The realistic threat is sloppy or prompt-injected code, not a targeted
attacker; the proportionate answer had to add no OS-level machinery
(containers, seatbelt profiles — explicitly rejected as over-engineering).

**Decision:** Four probe-gated layers, no override in any mode. (1) A
static capability scan refuses named capabilities before execution —
tripwire for slop, honest label: it sees the doctor file only. (2) The
doctor process runs under Node's permission model (writes, subprocesses,
and native addons denied — worker threads exist only as the import guard's
carrier and inherit every denial; reads open; verify writes to the temp
dir only). `--allow-worker` exists solely for the import guard's hook
thread — denials verified to propagate into worker threads (fs write and
subprocess are denied inside them). Node prints a SecurityWarning for the
flag on
every run; it is suppressed (`--disable-warning=SecurityWarning`) because
the verified behavior is recorded here instead — the banner would alarm
every run while changing nothing. (3) An import guard
(module resolve hook) refuses every module a doctor tries to reach:
builtins, helper files, npm packages, static, dynamic, or computed — a
doctor is a single self-contained file (the guard itself stays a
standalone hand-maintained file in bin/, the one exception to the tsc
build: a resolve hook may not import anything). (4) The network globals (fetch,
WebSocket) are deleted from the process; with imports vetoed there is no
socket API left. `ctx.search` answers over a dedicated channel: the host
runs ast-grep, the doctor asks. Amends D4: the Engine seam earned a
module when it had two call sites; the sdk's legacy direct fallback was
later deleted (a channel-less ctx.search fails loudly instead of running
ast-grep unconfined), leaving the host as Engine's one caller — the module
stays for locality: it is where a future backend slots in alone.

**Consequences:** Old runtimes degrade to fewer layers (probe-gated, never
to zero — the static scan is unconditional). Network on future runtimes
gains a real deny flag eventually; the global strip covers today's.
Residual honesty: process.env is readable (no outbound channel exists),
DoS is bounded by the loader timeout, the search root check is lexical (a
symlink inside the target pointing out is followed — accepted under the
slop-not-adversary model), and no layered scheme rules out
engine-internals exotica — the issue #3 tripwire (escalate if third-party
doctor distribution ships) stays armed.

---

## D18 — Tests are not production reads: run excludes them by default

**Date:** 2026-09-07

**Context:** The first real-world scan (a production Convex app, ~970
files) returned 1008 findings, the majority from test files — mocked
`ctx.db` calls in fixture arrays, `Date.now()` in seeded documents,
`.collect()` in test helpers. Tests mimic production shapes without being
production reads; scanning them floods findings and buries real signal
(a first-run wall of a thousand findings is an uninstall). One doctor's
fixtures cannot see this class: it is a property of what a run means.

**Decision:** The exclusion lives in the platform, not in doctors:
`ctx.files.list()` drops `*.test.*`, `*.spec.*`, and `test/`, `tests/`,
`__tests__/` directories by default (sdk walk, one law, every doctor).
A run opts back in with `--include-tests` (Mode carries it; argv
`<root> --include-tests`). `ctx.files.read()` is never filtered — an
explicit path is a doctor's deliberate choice. Verify always lists
everything its fixtures seed: the sandbox is the doctor's own world, and
a seed named `*.test.ts` is deliberate test data (effect-doctor's
sleep-in-test check depends on it). Fixture-named test files therefore
remain testable, and test-focused checks run under `--include-tests`.

**Consequences:** Doctors get quieter and more honest on real repos
without changing a single check; findings counts drop to production
reads only. A doctor that wants to inspect tests must ask the user to
pass `--include-tests` (documented in blindSpots where relevant —
effect-doctor's sleep-in-test says so). Files under directories merely
named like tests (`spec/`, `__mocks__/`) are not excluded; the pattern
is deliberately conservative. Story files (`*.stories.tsx`) are not
tests and stay included.

**Amended 2026-09-07:** the law now reaches every read capability. The
convention lives in contract.ts as one predicate (`isTestPath`) with one
derivation (`includeTestsFor`: run → flag, verify → everything), and the
search host filters matches under the same law — as first shipped, only
ctx.files.list excluded, leaving ctx.search flooding test-file findings
on a default run. Prose narrowed to "test-named code files" to match the
enforced pattern exactly (a `notes.test.md` still lists for doctors that
scan .md).

---

## D19 — The score is the share of clean files, not a subtraction

**Date:** 2026-09-07

**Context:** The first real-world scan surfaced it: 664 warnings on a
628-file repo scored 0/100 — "Critical" — while 491 of those 628 files
(78%) had zero findings. Linear severity subtraction (100 − 10·errors −
4·warnings − 1·info) floors on any large codebase and conflates "much
bad code" with "mostly good code with concentrated problems." React
Doctor's score stays high with findings present (98/100 in their docs
example) because it
is density-normalized — though theirs is computed by a closed server
API, which contradicts any-doctor's no-cloud posture and would make the
number unexplainable.

**Decision:** score = 100 × (1 − burden/filesScanned), where each file's
burden is set by its worst finding: error 1, warning 0.5, info 0.1.
Locally computed, deterministic, explainable in one sentence a user can
verify by counting files. Zero findings anchor at 100; an empty scan is
also 100. Renderers pair the score with the raw counts ("491/628 files
clean") so health and work are never conflated. The same change
recalibrated convex-doctor against real-codebase feedback: the clock
check now flags only measuring/branching uses (stored timestamps are
safe per Convex semantics and were 259 of the 664 findings), unbounded
subscriptions demoted to info (the call site cannot see the query's
bounds), and take/first/unique-terminated index chains are exempt
(the terminator bounds the read).

**Amendment (2026-09-07, dashboard):** The dashboard header no longer
shows the cohort score — with several doctors on screen it read as
belonging to whichever row was selected. The header now carries the
selected doctor's own score (bar and clean-files line scoped to it);
every doctor row keeps its compact score, and the detail pane dropped
its copy. The repo-wide score remains the report/CI surface, where one
number for a run is the job.

**Consequences:** A single noisy check can no longer zero a score — it
costs only the files it touches, which points pressure at doctor
calibration instead of punishing the repo. Small repos are twitchier
(one warning in two files costs 25 points) — honest density semantics.
Severity weighting is a named constant (FILE_BURDEN), tunable when
field data argues. A remote metrics/score API (doctors run, findings
resolved over time, opt-in telemetry) stays parked — see Open
questions.

---

## D20 — The analysis ladder: factory first, engine second, migration last

**Date:** 2026-09-08

**Context:** An external review of 8c3ba52 (confirmed against source)
found: compareFindings keys on file:line only — a wrong-rule finding at
the right line passes, and duplicate findings collapse (the gate is
rule-blind for multi-check doctors); three real precision bugs in
async-doctor (same-line Promise.all consumption invisible because the
consumer scan starts after the declaration LINE, not point; `await
jobsArray` wrongly counts as consuming the array's promises; a bare
discarded `items.map(async ...)` without a const assignment is never
seen); the headless run exits 0 with findings (no CI gate); and the
score rises when clean files are added (accepted — density metric,
D19's never-conflate rule covers it). The three async bugs are bug
CLASSES, not instances: wrong region anchor, wrong semantic assumption,
over-narrow trigger — every authored doctor will re-make them, and the
single-file law replicates the primitives that carry them.

A key decomposition: the async class needs no type inference or
dataflow. `const jobs = X.map(async ...)` proves array-of-promises at
the declaration syntactically; what regex cannot do is collect the
REFERENCE SET of that binding and check each reference's shape. So the
SDK surface that fixes the class is: node-context queries + binding
references. Regex keeps its legitimate home: filenames, naming
conventions, text inside identified literals.

**Decision — three stages, platform before migration:**
- **Stage 0 (factory, no new engine):** fix the three async-doctor bugs
  each pinned by new fixtures; compareFindings becomes rule-aware and
  multiset (`rule:file:line`, duplicates detected) with the fixture
  migration that follows; generate gains an adversarial counter-fixture
  step — a second pass attacks the doctor with lookalikes, same-line
  variants, and semantic traps before it ships (breaking the
  shared-blind-spot problem of self-graded fixtures).
- **Stage 1 (ast-grep expansion, no new deps):** expose structured
  queries and enclosing-node context through ctx.search (killing the
  brace-counting class with the engine we already ship), and
  ctx.files.readMasked() (killing the masking-drift class).
- **Stage 2 (the oxc adapter behind the Engine seam):** binding and
  reference queries as ctx.analysis.*, host-side like the search host
  (Confinement intact). oxc is an optional engine — same posture as sg
  on PATH — with honest capability degradation: checks declare the
  analysis they need, narrow without it, and say so in blindSpots.
  Sequencing is deliberate: migrating bundled checks before the
  primitives exist buys nothing; the bundled doctors migrate as the
  SDK operations' first customers and become the reference examples
  the skill teaches from. Stage 2 also unblocks slop-doctor: dead-export
  and write-only-field are relational checks grep can only approximate.

Also queued from the same review: the CI gate chapter (failure
thresholds like --fail-on error, --format json, baseline/diff-scoped
reporting) — already this log's oldest open question, independently
reconfirmed as the top adoption lever.

**Consequences:** Generated doctors stop being responsible for parsing
code with regex; they compose reliable analysis operations. Checks
whose promised behavior exceeds the available engine narrow honestly
instead of approximating silently. The bundled pack's text-based span
tracking is temporary scaffolding — expected to migrate, not to grow.

**Amendment (2026-09-08): Stage 1 shipped as primitives + pilots.**
`ctx.search.rule` (pattern + inside; `inside.stopBy` defaults to `end` —
deliberately diverged from ast-grep's neighbor default, per the repair
log's stopBy lessons), Matches enriched with end positions and
metavariable captures (multi-captures as bare-name arrays, ast-grep's
separator commas filtered at the seam), the host payload extended in
place with an op discriminator (no protocol bump — runner and loader
ship atomically), and ast-grep invoked by its current name with an sg
fallback. `ctx.files.readMasked()` is the one masking implementation —
offsets preserved as an interface guarantee. Two checks migrated as the
pilots: the async fetch check (the `$$$ARGS` capture replaced its
argument brace-counting) and async-doctor's masking reads (its private
maskNonCode copy deleted; the other three doctors' copies remain until
the bulk trigger). The bundled pack's bulk migration is deliberately
deferred, with named triggers: the next D20-class bug found in the old
string-surgery layer, or Stage 2's start (it needs the proving ground)
— zero users make churning four working doctors unjustified until then.
Agent guardrails shipped with the surface: query validation with typo
suggestions, verbatim engine errors echoing the query, too-old engine
detection, and the skill's rule-query section teaching the stopBy
default, the capture-array shape, and the positive-fixture requirement.

**Amendment (2026-09-08, later): Stage 2 shipped — the identity engine,
analysis as data.** The engine facts first: oxc's semantic layer is not
exposed to JavaScript (their issue #22985), so the adapter is
oxc-parser (fast TS parse, an optionalDependency — install failure never
kills any-doctor) plus eslint-scope (scope/reference resolution, a
regular dependency), behind one swappable module (src/analysis.ts); if
oxc ships JS semantics someday, the adapter's implementation swaps and
nothing above it moves. The language posture is decided, not implied:
analysis is per-language adapters with TypeScript/JavaScript first —
the same seam accepts a second language later without doctor changes.
`ctx.analysis.bindings(file)` answers once per file (host-side model
cache keyed by mtime+size) with every binding's declaration span and
references in ctx.search's position convention — shapes compose with
identities by position, which the pilot proves. The op family gained its
third member; decoding moved to contract.ts where unknown ops fail
loudly instead of silently becoming pattern searches. Degradation is
data: CheckMeta.needs declares what a check wants, the runner records
capabilities on every run, and the report renders "narrowed" — including
for zero-finding checks, where a narrowed clean must never read as a
full-power clean. Availability is honest data (ctx.analysis.available,
no-host answers false for narrowing decisions while bindings() fails
loudly like ctx.search), and verify pins both paths: fixtures carry
`analysis: "on"` (honest skip where the engine isn't installed) or
`"off"` (forces the degraded path — expectations may legitimately
differ). The pilot is unawaited-async-map's identity path: per-element
consumption, same-name bindings in other scopes, and never-reassigned
let targets are now checked (the degraded path keeps its declared blind
spots, pinned by "off" fixtures); 40 fixtures cover both paths.

**Amendment (2026-09-08, latest): one invocation per doctor.** The
pilot's first shape — nine separate rule queries — measured 2.2× slower
than main on a 300-file repo: every ctx.search call spawns the engine,
and a spawn costs ~85ms wall regardless of repo size (process start
dominates; scanning 300 files is 6ms of CPU). The identity engine was
innocent (35ms to resolve all files). The fix is a fourth channel op
that was implicit all along: `ctx.search.rules` — many named rules in
ONE ast-grep invocation (inline rules separated by `---`, matches
returning tagged with their rule's id). The pilot now asks all ten of
its questions in one spawn and measures within ~100ms of main; the
skill teaches the rule (many questions → one batch) beside the op.

---

## D21 — The semantic repair: claims may not exceed the analysis, and the analysis now sees TypeScript

**Date:** 2026-09-09

**Context:** Two external audits of slop-doctor on a real 630-file
TypeScript/TSX codebase found systematic false positives across specific
identifiable classes (unused-import, unread-binding, and hostname checks
each produced findings that were overwhelmingly or entirely wrong; the
audits confirmed specific true findings in the dead-export and duplicate
checks). The mechanisms: the identity engine
(oxc-parser + eslint-scope) did not resolve JSX references or type
positions, so JSX-used imports read as unused; the masker treated the
slash in JSX closing tags (`</Link>`) as a regex opener, phantom-masking
subsequent code and defeating even the textual backstop; the duplicate
check compared masked bodies, erasing the literal values that
distinguish implementations; export detection was regex over text and
broke on semicolons inside type annotations; the object-rest exclusion
idiom (`const { secret: _s, ...safe } = x`) was flagged as unread; QA
throw-guards were described as environment routing. The deepest
finding: fixtures validate examples, not reliability — historical
review evidence proves a problem occurs, not that a detector's pattern
recognizes it.

**Decision:** Claims may not exceed the analysis, and the analysis was
 upgraded until the claims were cheap:

- **The scope layer is @typescript-eslint/scope-manager** (replacing
  eslint-scope over the same oxc AST): JSX references and type-position
  references now RESOLVE. Two language facts are computed from the AST
  and carried on every binding — `exported` (every declarator,
  destructured pattern, and specifier under an export statement; no
  text matching) and `excluded` (the object-rest omission idiom).
  Doctors consume facts; they never re-derive them with regexes.
- **The masker no longer treats a slash after `<` as a regex opener**
  (JSX closing tags are not regexes; comparison-before-regex is
  vanishingly rare next to JSX).
- **The duplicate check compares bodies with literal values preserved**
  (comments dropped via the masked twin) — `replace(/\\s+/g, "-")` and
  `replace(/\\s+/g, "_")` are different implementations. Severity
  demoted to info: duplication establishes maintenance risk, not a bug;
  each finding names its counterpart files.
- **Dead exports are candidates, not verdicts** (info): the consumer
  index collects named imports, namespace members, and DYNAMIC import
  specifiers (read from raw source — masking blanks path strings);
  generated files (`.gen.`, `__generated__/`, `generated/`) are
  exempt; the finding message says "candidate".
- **The hostname check claims routing only when routing is proven** —
  the branch must assign or return a URL-shaped constant; throw guards
  are enforcement, not routing.
- **The reviewer's seven counterexamples are frozen fixtures** (29
  total) and engine/masker regression tests pin the facts.
- **prepublishOnly runs the full suite**, not just the build: the
  fixture gates are the registry's promise, so they fire before every
  publish.
- **The skill's authoring guidance was rewritten**: the regex-export
  and occurrence-count workarounds are gone, replaced by the engine-
  facts law and the unknown-is-not-unused rule — newly generated
  doctors must not reproduce 0.0.4's failure modes.

**Consequences:** On the audit codebase: 264 findings → 169; unused
imports 51 → 1 (a generated file, now exempt), unread bindings 37 → 0,
hostname 4 → 0; every audit-confirmed false positive cleared and every
audit-confirmed real finding (two dead prompt builders, the duplicated
schema helper family) still reported. Remaining honest noise: dead
export candidates in repos whose consumers are string-built or
test-only (blind spots declare both). The deeper process rule stands
for every future doctor: measure per-rule precision on real unfamiliar
repositories before shipping warning severity — examples passing is
not precision.

---

## D22 — convex-doctor: the same law, applied to the second doctor

**Date:** 2026-09-09

**Context:** The external audit of convex-doctor on the same 630-file
codebase found 387 findings with at least 118 false positives: 80
"unawaited" calls that were members of awaited Promise.all arrays (the
check had no consumption context at all); 27 transaction-clock warnings
inside actions, where the deterministic-clock restriction does not
apply; all 5 "index without range" findings had real bounds inside
multi-line callbacks whose internal semicolons truncated statement
reconstruction; all 4 "write in query" findings were ctx.runQuery,
which QueryCtx supports (a wrong platform premise, not a parsing bug);
both missing-validator findings were chrome.tabs.query — a browser API
mistaken for a Convex function because function recognition was
namespace-blind.

**Decision:** D21's law — claims may not exceed the analysis — applied
check by check:

- **Consumption context before "unawaited":** a bare ctx call line is
  exempt when its statement context contains a promise combiner
  (Promise.all/allSettled/race/any, .then/.catch/.finally,
  Effect.runPromise) or a promise/array assignment, walking back to the
  statement start and forward across one array-close boundary.
- **Function kinds are facts:** function spans carry their kind; the
  clock check skips actions (live clock, no restriction). The Math.random
  wording is corrected — a seeded sequence, not one repeated value.
- **Platform premise fixed:** ctx.runQuery is legal inside queries (same
  read snapshot); only mutations, actions, and scheduling are flagged.
- **Server-side checks are import-gated:** files must import from
  convex/server or _generated/server — chrome.tabs.query is not a Convex
  function. Client checks (useQuery) and chain checks (ctx.db.query
  implies Convex) stay ungated.
- **Range detection reads a look-ahead/look-behind window** joined with
  single spaces (squashing to nothing glued `return q.eq(` into
  `returnq.eq(` and destroyed the word boundary): unparseable spans are
  UNKNOWN, not unbounded.
- **One finding per chain, the most specific one:** filter-table-scan >
  index-without-range > index-filter-combo, with the generic
  unbounded-collect only when no specific diagnosis applies — the
  audit's rateLimiter 73/74/75 triple is now one finding whose fix
  (bound the index) is the reviewer's own recommendation.
- **Severity honesty:** spread-into-patch, public-api-in-server-call,
  and sequential-run-in-loop are info review candidates — presence is
  visible, consequence is not. The seven audit counterexample shapes
  are frozen fixtures (49 total).

**Consequences:** On the audit codebase: 387 findings to 233; unawaited
116 to 17, clock 48 to 21, index-without-range 5 to 2 (both true
positives the reviewer's own fixes confirm), write-in-query 4 to 0,
missing-validator 2 to 0; every audited false-positive site cleared and
every audited real finding (rateLimiter, the billing lifecycle scans)
kept. The remaining large groups are declared-info review candidates
(subscriptions 108, spreads 28, public-api 24) whose blind spots say
plainly what they cannot establish.

---

## D23 — The claim contract and the shared innocent corpus: prevention as executable

**Date:** 2026-09-09

**Context:** D21 and D22 repaired the same disease twice: checks whose
claims exceeded their analysis, validated by fixtures that tested
examples rather than reliability. The external reviewers' deepest point:
"fixtures validate examples, not general reliability" — and their
strongest recommendation: "make the important requirements executable."

**Decision:** Two mechanisms, both enforced by the verify gate:

- **The claim contract.** Every declared check states `claim` (one
  sentence: the observable condition detected, not the consequence),
  `lookalikes` (innocent shapes that must stay silent — corpus
  candidates), and `onUnknown` ("narrow" or "skip", required when the
  check declares engine `needs`). Verify refuses to certify a doctor
  whose checks lack these — exit 3 with guidance. "This asynchronous
  code is unsafe" is not a claim; "this expression discards a promise"
  is. The gate cannot prove reasoning is correct, but it can make
  unstatable claims unshippable.

- **The shared innocent corpus.** `fixtures/innocent/` holds files that
  look guilty but aren't — the audit counterexamples as commons. Every
  doctor's verify automatically runs against the corpus with
  expected: []; a finding there is a false positive by definition,
  whoever wrote the check. The corpus ships in the npm package and
  grows with every audit's discoveries.

All 41 checks across the five bundled doctors now carry contracts.
The skill teaches the contract as a required section. The D21 wording
was corrected: the audits measured class-level false-positive rates,
not report-level precision — the decision log now says so.

**Consequences:** A new doctor cannot be certified without stating what
it establishes; a regression against any known-innocent shape fails the
gate; and the corpus compounds — every future audit's counterexamples
enlarge the commons. What this does NOT do: guarantee correctness on
unfamiliar repos (the reviewers' caveat, adopted verbatim), or replace
independent evaluation — the held-out set and per-check precision
measurement remain the tier-2 process.

---

## D24 — Sensitivity as executable: the duplicate-location probe and the sensitivity corpus

**Date:** 2026-09-09

**Context:** D23's innocent corpus catches false positives but has no
complement for false negatives — patterns that MUST produce findings.
The advisor's two highest-certainty recommendations: a framework test
for the dedup disease class (the billing.ts bug: three identical
query chains in separate functions, one finding, because dedup keyed on
normalized statement text — the next agent's doctor could reintroduce it
with a different scheme), and a sensitivity corpus of confirmed-real
audit patterns.

**Decision:** Two mechanisms, both in the loader's verify branch after
the innocent corpus:

- **The duplicate-location sensitivity probe.** Every verify takes the
  doctor's first flag-shaped fixture (non-empty `expected`), plants the
  same violation at a second location — a byte-identical twin module of
  the flagged file, `__probe_twin__/<name>` — and demands the finding
  count across the two locations at least DOUBLE the fixture's expected
  count for that file. No text is transformed (an earlier shape wrapped
  the body in functions and stripped exports; that changes what
  text-keyed checks see and broke cross-module identity checks — the
  twin is transform-free by design). The assertion is a floor, not
  equality: checks that flag duplication itself may honestly report the
  twin, and over-reporting remains compareFindings' jurisdiction.
  Same-file collapse is still caught: a doctor that collapses the
  billing triple to one finding per file reports 2 across the pair
  where 2× the expected count is demanded.
- **The shared sensitivity corpus.** `fixtures/sensitivity/` — case
  directories of seed files plus an `expect.json` mapping doctor id to
  expected findings. A doctor only runs the cases it has stakes in
  (no row at all otherwise). Seeded with the three audit-confirmed
  patterns: the rateLimiter unbounded index collect (one finding, fix:
  bound the index), the billing triple (three identical chains, three
  findings at three chain-start lines — the dedup regression frozen as
  data), and the dead prompt builders (two consumerless exports).
  Grows with every audit's confirmed-real findings, like the innocent
  corpus grows with its counterexamples.

**Consequences:** A text-keyed dedup scheme fails verify before any
audit; a regression that silences a known-real pattern fails verify by
name. The corpus ships in the npm package (`fixtures` is already in
`files`). Doctors whose checks declare analysis needs skip the
analysis-on paths honestly when the engine is absent, same as ordinary
fixtures. What this does NOT do: measure precision on unfamiliar repos
(the held-out set remains tier-2 process), or replace the per-fixture
gate — the probe and corpus are reliability floors beneath it.

**Amendment (2026-09-10, review loop):** The probe was hardened after
review found the twin-only shape missed the spec's central clause (same
FILE, twice): it now plants three locations — the untouched original, a
byte-identical twin module, and a pair file with the violation doubled
inside one file — counting only the rules the fixture expected. The
same-file pair rule applies only when the witness fixture itself seeded
two or more expected findings in one file: that is the proof the check
reports per-violation rather than one verdict per file (openrouter's
"no error check anywhere in the file" is a legitimate file-scoped
claim, and the probe must not read its single pair finding as
collapse). Witness selection picks the fixture with the most expected
findings in one file; the skill tells authors to seed a two-violation
fixture so same-file dedup is policed. A pair file yielding ZERO
findings of the expected rules is exempt by design — the pair wrap
strips exports and nests bodies in functions, which can remove the
context a check needs (an export-keyed check cannot fire there); the
original and twin assertions still apply. The probe row's name says
when no two-in-one-file witness exists (same-file collapse unpolicied).
The synthetic test-stake case
left the shipped corpus (tests point ANY_DOCTOR_CORPUS_ROOT at their
own trees) — the commons hold audit patterns only.

---

## D25 — The Certification harness: verify-mode policies leave the loader

**Date:** 2026-09-09

**Context:** The architecture review after tier 2 found the doctor
loader accreting: its verify branch inlined five policies (claim
contract, fixture gate, innocent corpus, duplicate-location probe,
sensitivity corpus), with the sandbox scaffolding repeated 3×, the
corpus walk 2×, and the analysis-skip block 3×. The loader's stated
job is Doctor-run choreography — decode, confine, frame — and every
future prevention tier (the release diff is next) was on a path to
growing a 400-line main().

**Decision:** Extracted `src/certify.ts` — the Certification harness —
behind one interface: `certify(mod, fixtures) -> FixtureResult[]`,
plus `runOnce` (shared with the loader's run mode) and
`validateClaimContract` (throws `ClaimContractViolation`; the loader
renders it and exits 3). One sandbox helper (`inSandbox`), one corpus
walker (`collectSeed`), one skip policy constant. The loader shrank to
decode/confine/import/frame choreography. Confinement holds: the
harness is a static import resolved before `confineProcess()` registers
the guard, exactly like sdk and contract before it.

**Consequences:** Certification policies are testable through one
in-process seam (test/certify.test.mjs runs the full gate without a
loader spawn); the release diff (tier-2 item 3) lands as a policy in
the harness. Candidate 2 from the same review — host-side span
primitives replacing the doctors' private text surgery — remains open
and is the next deliberate staging.

---

## D26 — The text-surgery seam, stage one: one masker, and spans as an AST fact

**Date:** 2026-09-10

**Context:** The architecture review's second candidate: the doctors'
private text-processing copies disagreed in exactly the ways the audits
exploited (maskNonCode ×3, brace-counting span scanners ×4, delimiter
matchers ×6, statement walkers ×3). D20 deferred the bulk migration on
named triggers; the D21/D22 audit bugs in that layer fired the trigger
twice. A shared importable module stays forbidden (single-file law +
import guard), which is what makes ctx the seam.

**Decision — two stages shipped, bulk migration still on triggers:**

- **The masker migration (completing D20 Stage 1).** The three private
  maskNonCode copies (convex, effect-v4, openrouter) are deleted;
  ctx.files.readMasked is the one masking implementation for every
  bundled doctor. Behavior upgrade, not a rewrite: readMasked is
  regex-literal aware (D21) where the private copies blanked only
  comments and strings. All fixture gates + corpora green unchanged.
- **`ctx.analysis.spans(file)` (a new analysis kind).** Every
  function-like span — functions, methods, arrows, classes, with name,
  asyncness, and extent — computed from the AST the engine already
  parses, cached beside the bindings models (mtime+size, its own cache).
  The `needs` vocabulary gains "spans". Pilot: slop-doctor's duplicate
  check now consumes AST spans at full power and keeps its brace-counting
  scan as the declared degraded path (needs: ["spans"], onUnknown:
  "narrow"), pinned by an analysis:"off" fixture — the D20 pattern of
  primitives + pilots, bulk migration deferred until the remaining
  consumers' triggers fire (convex's kind-carrying spans and the
  statement-boundary walkers are the named next customers).

**Consequences:** A brace-counting bug class (semicolons in multi-line
callbacks, braces in strings) is fixed once behind an interface with
engine-level regression tests, instead of re-made per doctor. The
doctors' remaining private helpers are the declared-degradation
scaffolding D20 predicted would migrate, not grow.

---

## D27 — Architecture review disposition: the cohort was already deep

**Date:** 2026-09-10

**Context:** The review's third candidate proposed deepening — or
deleting — the cohort layer, whose interface was reported as re-exporting
both sides (runner types, report types, its own progress shape).

**Decision:** On inspection against the current source, the module is
already the deep version: one function (`runCohort`), a small interface
(CohortSpec + a progress callback), owning the bounded pool, the crash
fold, the capability fold, the file-count policy, and the timing; no
type re-exports; the command layer composes discovery and rendering
around it. Deleting it would push the fold back into an already-large
cli.ts — the deletion test says keep. The one real wart was fixed:
`skippedUnsafe` no longer ships as a placeholder the caller must patch
onto the result — the discovery fact rides in with the spec, and the
outcome is complete as returned (pinned by a cohort test).

**Consequences:** Future reviews should not re-suggest this; the
remaining card-2 staging (convex's kind-carrying spans, the
statement-boundary walkers) is the open architecture work, recorded in
D26.

---

## D28 — Call facts and explicit per-check coverage

The 0.0.7 audit found that lexical proximity could both report a consumed promise
and suppress a genuinely discarded one. `ctx.analysis.calls(file)` now provides
immediate usage, scoped receiver identity, handler registration facts, and direct
clock differences. Convex policy consumes those facts and abstains outside its
supported shapes. Query chains use linked call locations rather than text keys.
Generic subscription and mutation nondeterminism claims have been retired.

This supersedes D24's automatic duplicate-location rewriting. Certification now
uses explicit context-preserving witnesses per check and declared reporting unit.
An occurrence warning/error without two distinct same-file locations fails;
legacy undeclared coverage and unavailable engines are visibly not exercised.
Optional columns distinguish same-line occurrences throughout the report pipeline.

This is a bounded repair, not whole-program promise verification. See
[doctor reliability](doctor-reliability.md) for release evidence and known limits.

---

## D29 — Agent review, remembered decisions, and team convergence

**Date:** 2026-09-10

**Context:** The maintainer clarified three priorities: catch recurring AI-code
concerns beyond ordinary lint configurations; make after-coding review useful for
agents; and let people use their own agents to author codebase-specific doctors.
The discussion also established that decisions must persist through npx use,
be shareable across teams, and remain practical on massive codebases.

**Decision:** Keep contextual review candidates alongside defect and project-policy
checks. Explain their evidence and limits; correctness is not established by
finding counts, scores, or author-written fixtures alone. Users may record a
reasoned accepted/not-applicable decision and reverse or reassess it later.

Plan CLI-owned finding state with local SQLite and Git-tracked authoritative
project decisions/configuration. Create state lazily when needed, without mandatory
init. Doctors keep their existing read-only analysis contract. Team convergence
uses the checked-out Git records; databases and private scan histories are local.
Observation, review disposition, and claimed fix are distinct. Partial scans,
changed detectors, and uncertain identity must not become silent resolutions.
Bounded storage, output, and memory are design requirements from the first slice.

**Consequences:** The current direction is in [vision](vision.md); the next feature
has a [proposal](plans/finding-lifecycle/proposal.md),
[design](plans/finding-lifecycle/design.md), and
[milestones](plans/finding-lifecycle/milestones.md). Begin with identity and scan
provenance before building persistence around source line numbers. Exact schemas,
SQLite binding, commands, history defaults, and score/gate behavior are open choices,
not implicit requirements. This decision records direction, not shipped behavior
or authorization to publish.

This supersedes older roadmap language making registry/init the next prerequisite,
blanket fixture-proven-precision claims, and a permanent prohibition on CLI-owned
scan state. Existing read-only scans remain supported. Historical results and
previous decisions retain their original context; current feature availability
is in [features](features.md).

---

## D30 — Host-derived finding identity in the stateless diff (A1+A2)

**Date:** 2026-09-10

**Context:** The analysis-improvements plan's first delivery (A1+A2) was
implemented on branch `implement/analysis-a1-a2`: occurrence evidence,
movement-aware Git-base comparison, and provenance — with the acceptance matrix
as tests and a real-target smoke.

**Decision:** Finding identity v1 is **host-derived only** — no `Finding`
contract change, no doctor rewrites. Evidence per occurrence: doctor
namespace/check key, root-relative file, sha256 of the whitespace-normalized
flagged line, column relative to the line's indentation, and the innermost
enclosing function-like span when the analysis engine parses the file.
Coordinates stay line/column; no byte offsets join across engines (ast-grep is
UTF-8, the analysis model UTF-16 — a content digest sidesteps the conversion).
Evidence comes from one post-scan read per file that produced findings; a
finding past end-of-content is stale and never matches; mtime/size are trusted
nowhere.

Matching is a single-pass multiset over the full key: cardinality preserves
duplicate counts (a third identical occurrence cannot hide), occurrences
without structural context on either side share the "none" bucket (the
engine-off fallback — React Doctor's proven scheme), and a context claim on
one side against no context on the other refuses continuity (parse failure
between scans is a source change). Unmatched occurrences are added/absent, so
the gate only ever sees more findings. Doctor-program digests are recorded per
side; a mismatch refuses continuity outright (all added, all absent).

`compareFindings` is unchanged and remains the fixture gate — certification
still fails findings emitted at wrong locations. Diff outcomes are
added/continuing/no-longer-detected with `contextFallback`, `ambiguous`, and
`stale` surfaced in report, JSON, and gate paths.

**Consequences:** Movement no longer reads as added-plus-resolved in `--base`.
Verified on a real target (sift-skills, 632 files, 403 findings: 402
continuing, 1 added cross-checked against git — a gitignored build artifact
present only in the working tree). Synthetic identity/comparison scale
(all-unmatched worst case): 10k ≈ 60ms, 100k ≈ 0.5s, 1M ≈ 5s and ~1.1GB heap —
a recorded limit of this layer, not scanner capacity. Two smoke-found defects
were fixed with regression tests: evidence emission now preserves input order
(a doctor's findings interleave files across checks, and regrouping
misattributed comparison indices), and `resolveDoctorPath` stat-checks
`isFile` (the verbatim-slug candidate resolved `.` to the bundled doctors
directory, which then crashed under Confinement).

**Amendment (identity repairs, same branch):** an independent adversarial
review found four defects, all reproduced and repaired. (1) The
whitespace normalization collapsed string/template/regex interiors —
`"a  b"` and `"a b"` compared equal; normalization is now a quote-state
scanner that collapses only code regions, with a conservative end-trim
fallback for lines it cannot resolve. (2) Provenance and evidence were
read after both scans — a doctor mutated between executions still
reported comparable, and a file restored after the head scan lent the
base its old bytes for a false continuity. Doctor digests are now
captured before each side's scan, evidence is captured at
scan-adjacency from an immutable source map, and a consistency recheck
marks post-capture changes stale. **The original snapshot-policy claim
that the failure mode was conservative is withdrawn** — the restore
direction produced false continuity, the dangerous class. (3) Multiline
expressions: the line-only deferral is superseded by the A1 hybrid —
`Finding` carries an optional host-validated evidence range (bounded at
50 lines; invalid shapes fall back visibly), continuation-line edits now
break identity, and matches are scoped (`range` vs `line`) with
line-scoped matches surfaced as `lineScoped` so dismissal reuse can
refuse them. (4) Duplicate matching was quadratic; per-bucket cursors
make it linear (100k identical pairs in ~58ms — dev/identity-bench.mjs
is the benchmark of record).

Remaining limitations, explicitly not guarantees: an edit during a scan
itself remains undetectable (adjacency narrows the window, it cannot
close it); receiver/declaration linkage beyond the innermost span is
still unused; same-line occurrences need doctor-supplied columns; bundled
doctors do not yet emit evidence ranges (all current matches are
line-scoped and say so); per-check compatibility revisions remain open
for M2. Persistent identity for decisions (M2) still open in the
[design](plans/finding-lifecycle/design.md).

---

## D31 — Remembered decisions, locally (M2): flat state, exact identity, gates stay raw

**Date:** 2026-09-11

**Context:** M2 ("remember one decision end to end") was implemented on
`implement/m2-decisions`, on top of the identity layer (D30 + repairs):
decisions attach to a finding's identity key, never a line number.

**Decision:** Local decisions are a flat, versioned JSON file
(`<target>/.any-doctor/decisions.local.json`) with atomic replacement —
NOT SQLite. Rationale: decisions-only volume is tiny; the temp+rename
gives interruption safety; the native-binding matrix is avoided; and the
documented coupling rule is auto-history ⇒ a database — so SQLite is
reconsidered when M4's observations/history arrive. Recording merges
per-key with disk (concurrent writers keep each other's records);
reversal overwrites (a union would resurrect the deleted key). No file
exists before the first decision; scans never require state; corrupt
state fails loudly and is never reset.

A decision requires a non-empty reason, carries a disposition (accepted /
not-applicable), attribution (actor as supplied, not verified identity),
and local scope only — project scope (Git-tracked, CI-visible) is M3.
Application is exact-identity-key: same check+file with different
evidence is surfaced reassessment, never a carried suppression. Decided
findings leave the ACTIVE list (report line, dashboard tree with a v
review view); gates and exit codes stay on RAW findings — a private
decision never changes CI. Surfaces: `any-doctor decide` (scan-resolving
--file/--line or exact --key), `any-doctor decisions` (list/--json/
--reverse), dashboard a/x with a reason prompt and u to undo. Copied
prompts are investigation-first and name the decide command with the
finding's key; JSON findings carry decisionKey + decision.

**Memory-review repairs (same branch, pre-publication):** an independent
adversarial review of the unstaged M2 snapshot found five defects plus
two agent-interface inconsistencies, all reproduced, all fixed with the
probes as permanent fixtures: (1) readKey dropped columns, so one
decision could hide two same-line findings — readKeyFor is now
column-precise everywhere; (2) a present-but-unreadable decisions file
read as absent and the next record REPLACED it — ENOENT is the only
absence, everything else refuses loudly; (3) decisions carried silently
across doctor changes — every record now stores provenance
(authored check revision when declared, else whole-program digest) and a
mismatch resurfaces the decision as reassessment, with `--key` decisions
resolving the current doctor by id or explicit path; (4) line-scoped
evidence ignored continuation lines — the digest now spans
bracket-unbalanced continuations (capped at 10), strictly conservative;
(5) stale evidence produced a repeatable location key that could
authorize hiding — stale findings carry no decidable key; (6+7)
`decisions --json` is JSON in every state (empty included) and exports
base64url keys. One fix-order bug was caught in verification: the --key
provenance block ran before base64url decoding and resolved a garbage
doctor id — moved after decode, pinned by the packed smoke.

**Second repair round (the repair-review findings, same branch):** (1)
the two remaining column-blind entry points — doctor-tree's SiteFinding
join and decide's scan resolution — now pass the column, so dashboard
acceptance resolves identity keys and --file/--line decisions store real
keys (pinned by a two-same-line-findings e2e: decide one, the other stays
active; JSON keeps both raw with per-finding annotations); (2) the
dashboard records provenance INTO the write instead of only its in-memory
copy — decisions survive restart without a false "doctor changed"
(pinned); (3) a null record in the store is the loud schema error, not a
TypeError; (4) conservative spans track RUNNING bracket depth — an inner
closing bracket no longer truncates the span — and include the final
physical line when the file lacks a trailing newline (both pinned);
(5) provenance compatibility is now revision-match OR digest-match — a
byte-identical program is compatible regardless of declarations, fixing
--key for revision-declaring checks while preserving revision churn
protection (pinned at the unit boundary). 370 tests; packed smoke: 632
files / 403 findings / zero crashes, and the scan→decide→rescan workflow
green end to end with restart parity.

**Consequences:** Verified end to end through a packed install on a real
repo: decide (scan-resolved) → fresh-process rescan hides the finding and
annotates it → inspect → reverse → decisions machinery gone. Review loop
1 sharpened three laws, now pinned by tests: (1) identical occurrences
sharing one identity are NEVER suppressed by one decision — the decision
is held back as ambiguous until the copies diverge (design.md's
"identical text in two places is not one finding," cardinality applied
to decisions); (2) the report's score renders over the ACTIVE list
(decided findings excluded) while JSON and every gate stay raw — an
explicit M2 choice recorded here, revisitable at M3's score-display
resolution; (3) a direct save onto corrupt state throws rather than
silently resetting. Known residuals, documented not hidden: sequential
writers merge safely, but a cross-process read-modify-write
interleaving can still drop one record (a lock arrives when real usage
justifies it); decision listing caps at 500 with --json as the
unbounded export; the review capture on diff runs is a second disk read
after the diff — the same residual class the identity layer documents.
Review loop 3 found a real boundary defect: identity keys contain NUL
separators and cannot traverse argv, so decide --key and decisions
--reverse were unusable from any shell — keys now cross shells as
base64url (encodeDecisionKey), printed by listings, carried by JSON and
dashboard prompts, decoded at every --key/--reverse boundary, with
mangled keys refused loudly. Loop 3 also corrected this log's honesty:
loop-1's commit message claimed a flags refusal that had not landed, and
"surfaced in report/JSON/dashboard" was then only partially true — the
corrections landed in loops 2 and 3, and this entry records that the
commit messages between D31 and here overclaimed twice. 359 tests.
Agent authority resolves as: whoever runs the command in the repo
decides; finer policy arrives with M3's project scope. Open for M3:
project-scope storage layout, Git convergence, CI application.

## D32 — Value Path makes recurring property proof reusable

**Date:** 2026-09-21

**Context:** OpenRouter and Deepgram each interpret the JS/TS value graph to
follow stable aliases, ordered properties and spreads, constants, mutation and
cycles before applying technology policy. The duplication is a correctness
problem: equivalent source can acquire different proof and uncertainty rules,
and every new Doctor author must rebuild analysis mechanics from raw facts.

**Decision:** `DoctorCtx.analysis` gains one singular language-neutral query,
`valueAtPath(file, subject, { at, path })`, and the `value-path` capability. It
establishes whether one static property path is present or absent at a specified
source observation, with digest-bound evidence. A present value exposes the
terminal source expression and, when proven, a string, number, boolean or null
constant. It does not expose AST nodes, binding ids, origins, normalized shape,
a traversable graph, named batching or automatic narrowing. Arbitrary operators,
predicates, callback execution, recursive serialization and cross-module runtime
interpretation remain outside the interface.

Observation is use-site-relative: prior mutation or opaque transfer is unknown;
the consuming use itself and later changes do not taint the earlier fact. A
missing property is absent, while an explicitly supplied language-level no-value
remains present and lets policy interpret it. Malformed requests and valid but
unsupported source return structured uncertainty through the existing semantic
host boundary. The Doctor decides whether an unknown answer narrows its Check.

JS/TS remains the only implementation initially. The public result is language-
neutral now, but no formal language-adapter interface is introduced until a
second language exists; one adapter would make that seam hypothetical. Raw
`ctx.analysis.calls()` remains the advanced escape hatch. Technology-specific
safe-transfer assertions do not enter Value Path: the Engine reports only proof
it can establish independently.

Deepgram and OpenRouter are the proving migrations. Their findings, locations,
messages, evidence, narrowing and score/grade presence remain identical. Only
the property-path mechanics actually replaced by the query are deleted; their
specialized identity and control-flow policy remains local. Later Doctors
migrate when that same deletion test demonstrates leverage. Accuracy changes
are reviewed separately from the architecture migration.

**Later audit note (2026-09-22):** The bundled-doctor modernization audit made
one separately reviewed accuracy change: Deepgram now trusts Value Path's unknown
result after a configuration is nested inside an object passed to an opaque call,
rather than reviving the old resolver's definite credential finding. The case
narrows because the opaque call may mutate the nested configuration. D32's
architecture and proof boundary are unchanged.

**Consequences:** Doctor programs become smaller policy modules over shared
semantic proof, while the host owns source integrity, caching, evaluation and
uncertainty. Certification gains one cross-language-ready conformance contract.
The 0.2.0 public Doctor contract grows, so the SDK guide, authoring catalog,
agent workflow, examples, declarations and capability reporting must ship with
the implementation; green runtime tests alone are not completion.

---

## D33 — A recipe is one locally complete module

**Date:** 2026-09-21

**Context:** Recipe knowledge was split across the contract's implied-capability
map, analysis-host query parsers, Doctor SDK evaluators, the authoring catalog and
the certification harness's challenge switch. A new recipe or a semantic change
required shotgun edits, and those parallel representations could drift even when
each individual file remained type-correct.

**Decision:** Every maintained recipe lives under `src/recipes/` as one locally
complete definition. The module owns its name, host kind, implied needs, query
parser, semantic composition, authoring detail and maintained challenge
generator. `src/recipe-definitions.ts` is the sole registry and exposes the small
selection interface used by the analysis host, Doctor runtime, authoring catalog
and certifier. Those consumers contain no recipe-name switches or recipe-specific
schemas, evaluators or fixture generators.

Generic semantic mechanics remain host-owned. Recipe modules receive an internal
evaluation runtime for prepared facts, identity, value disposition, option
presence and resource lifetime; this is an internal seam, not a second public
Doctor interface. Existing evaluator exports remain thin compatibility adapters
for repository tests and internal consumers. Public `DoctorCtx` methods, recipe
queries, findings, narrowing and certification behavior do not change.

**Consequences:** A recipe change is local and its documentation and adversarial
proof travel with its implementation. The deletion test now holds: removing a
recipe module removes its runtime, authoring and certification behavior, while
removing the registry would force selection logic back into every consumer.
Adding a recipe requires one module plus one registry entry and tests through the
registry interface. Mutation controls target the owning compiled recipe module.

---

## D34 — Architecture review of the runner boundary: five deepenings, three deferred

**Date:** 2026-12-06

**Context:** After the QuickJS runner landed and an adversarial pass fixed three
boundary defects, an architecture review weighted toward the recently changed
runner modules listed eight deepening candidates. The search defect had been a
read path that skipped the source inventory check, and that check was three
inline conditions inside the QuickJS bridge with no module of its own. Two
candidates were confirmed by probes as defects rather than only friction.

**Decision — done on the security branch:**

- **Source authorization is one module** (`src/source-authorization.ts`). Every
  guest-callable SDK operation declares its file access in a table that is
  type-checked against `DoctorCtx`; a method added without a declaration does
  not compile. The bridge keeps transport, deadlines and budgets. The source
  extension list has one home in `src/file-scope.ts`. Host-side containment
  checks stay as a second check; the host does not re-walk the inventory per
  request. `ctx.files.list` refuses a non-source extension instead of answering
  with an empty list.
- **The Doctor contract decodes meta and findings.** `metaProblems` and
  `findingProblems` live beside the types; the loader and source authorization
  call them. Unknown fields are left as inert data. This fixed a severity
  outside error|warning|info reaching the score as NaN.
- **The Engine owns its output dialect.** `runEngine` returns contract Matches
  with root-relative forward-slash paths; `RawSgMatch` is private. This is
  D17's stated reason for the module, made true. There is still one backend,
  so the gain is locality, not substitution.
- **Limit failures have one writer per side and one pair of readers.**
  `HostResourceLimit` and `DoctorLimit` construct them; `isLimitFailure` and
  `isHostLimitFailure` classify them. Inline limit numbers moved into
  `DOCTOR_LIMITS` and `HOST_LIMITS` with unchanged values.
- **The display-text rule applies at the decisions decode** as well as the
  runner's. The dashboard's one-line paint rule (`safeLine`) stays separate: it
  does a different job, and merging the two was considered and rejected.

**Decision — deferred, with the reason a later review needs:**

- **Locally complete capability definitions and one host-channel protocol**
  (D33's pattern applied to the six semantic capabilities and three search
  shapes). Real friction: one capability touches about six files and the wire
  types are declared separately at each end. Deferred because support for a
  second language will reshape the analysis kinds and the channel messages;
  doing it first would mean doing it twice. Revisit when that work starts or
  when the next capability is added, whichever comes first.
- **A scan session shared by the CLI and the Dashboard** (capture once, one
  active-list derivation, the identity-key layout private). Real friction and
  two real adapters. Deferred because it is outside the runner boundary and
  Git-shared decisions (M3) will reshape the same code; do it before or with M3.
- **The Gate owning the crash and skip half of the exit law**, which today
  lives in `cli.ts`. Small and worthwhile, but not on the runner path; left for
  the same later pass as the scan session.

**Consequences:** Adding an SDK method now forces a file-access decision at
compile time, and the rule is testable without QuickJS. Future reviews should
not re-suggest merging the two text rules or adding a host-side inventory walk
without new evidence. The three deferred items are open work, not rejected
designs.

---

## D35 — Supported platforms are what CI runs; relative identities have one form

**Date:** 2026-12-06

**Context:** The package declared Node `>=18` and had only ever been tested on
macOS. The first CI run on Windows failed 107 tests. Most traced to one cause:
relative file identities were made in several modules with `path.relative`,
which answers with the platform separator.

**Decision:**

1. **The supported Node range is the intersection of the runtime dependencies'
   declared ranges**, currently `^20.19.0 || ^22.13.0 || >=24`. The CLI refuses
   to start outside it instead of running with analysis unavailable.
2. **CI runs the full suite on Linux, Windows and macOS** at both declared
   minimums and the newest release of each later line. A platform or version
   outside that matrix is not claimed.
3. **Source inventory entries, match files and module identities are
   root-relative with forward slashes on every platform**, made by
   `relativePath` in `src/file-scope.ts`. No other module turns an absolute
   path into an identity.
4. **Child processes start in the package directory.** They name every file
   absolutely, and a child started in the caller's directory keeps it in use.
5. **The host-request transport lets one complete request wait for the
   previous response to flush.** The flush callback and the loader's next
   request are separate events with no fixed order, so treating the second as
   pipelining killed a legitimate doctor. A second waiting request is still
   refused, which keeps one response in flight.
6. **A test that depends on wall-clock speed names the outcome it accepts on
   shared runners.** The largest Convex scaling row may stop at the fixed
   guest execution deadline on CI and must then be reported as a partial scan;
   on the reference machine it must complete.

**Not done:** install-from-tarball testing, ARM and musl runners, Windows
junction and case-folding probes, and memory measurements outside macOS.

**Superseded in part by D36:** that list was worked through the same day. Item
6 no longer describes the Convex scaling test: the doctor's quadratic work was
removed and the test requires every row to complete on every runner.

## D36 — What the remaining platform work settled

**Date:** 2026-12-06

**Context:** D35 left install-from-tarball, ARM and musl runners, Windows
junction and case probes, and memory outside macOS as not done. Working
through them changed code as well as coverage.

**Decision:**

1. **`@ast-grep/cli` is an optional dependency.** It has no musl build and
   its install script fails there, which failed the whole install. Without it
   the engine uses an ast-grep installed system-wide, and a doctor that
   searches with no usable engine stops with the reason. The cost is that an
   install can now succeed without structural search; the package check
   requires that outcome to be reported as a stopped doctor and a partial
   scan.
2. **The fallback engine is `ast-grep` in the system's default program
   directories, and nothing else.** The worker has no `PATH`, so a directory
   the user's shell adds is not searched, and neither is one a scanned
   repository can write to. The old name `sg` is not tried.
3. **musl is supported for install and analysis, not for structural search.**
   That is what CI checks there. D35's rule stands: nothing outside the matrix
   is claimed, and inside it only what a job shows.
4. **The inventory confirms a directory with `lstat` before descending.** A
   directory listing's own type is not trusted to identify a link.
5. **The permission model is used under either of its names**, so Node 20 has
   the same host layer as later lines. Dropping Node 20 was the alternative
   and was not needed.
6. **The capability scan reads module names as code and keeps the stricter
   reading for a file that can run a string.** It still uses no parser: it
   runs in the CLI process on text the doctor's author controls.
7. **CI runs the package check on every job** and prints a memory observation
   on the Node 24 jobs. The observation gates nothing.

**Supersedes:** the "Not done" list of D35, except memory enforcement, which
no platform has.

## Historical open questions

Retained from earlier planning. The active lifecycle questions and their owning
milestones are in the [design](plans/finding-lifecycle/design.md).

- Opt-in metrics/score API (parked, D19): count doctors run and findings
  resolved over time the way React Doctor's score API does — valuable for
  the registry era, wrong before `npx any-doctor run` finds bundled
  doctors out of the box. Must stay opt-in; the local score stays the
  source of truth either way.
- Name: "any-doctor" is a working title.
- v1 surface: pure skill + harness, or skill + CLI from day one?
- Timing of the time-aware primitive (git blame / diff-scoped reporting — the
  trick that makes opinionated rules adoptable despite legacy backlogs, same
  as React Doctor's PR-diff CI mode).
