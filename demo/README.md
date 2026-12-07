# capability-gate demo

A self-contained fake repo: two healthy doctors, two malicious ones. The
demo directory has its own `doctors/`. The doctors bundled with Any Doctor run
alongside them, as they do in any repo.

    cd demo
    any-doctor run

What happens:

1. The malicious doctors never execute — not even imported. There is no
   prompt and no override. The dashboard opens straight over the healthy
   doctors, with one quiet note in its header:

       ⚠ 2 doctors could be malicious — skipped: bad, evil

   Exit code is 1 — a skip is a failure signal, but it never blocks the
   other doctors.

2. Naming a flagged doctor directly is a hard refusal, naming what it does:

       any-doctor run doctors/evil.mjs
       🛑 evil.mjs could be malicious (import, network, file write) — not running it.

       any-doctor run doctors/bad.mjs
       🛑 bad.mjs could be malicious (subprocess) — not running it.

3. Piped or CI-style runs behave the same, with the note in the text report:

       any-doctor run --all | cat

`evil.mjs` imports `node:https` (network) and calls `fs.writeFileSync`
(file write); `bad.mjs` shells out with `execSync` (subprocess). Their
recognized prohibited operations are refused by the static gate. Every doctor
and fixture module executes in QuickJS/WASM with validated SDK methods and
copied data. The guest has no Node, network, filesystem-write, subprocess, or
environment APIs. Reads are limited to the authorized source inventory through
`ctx`; initialization failure stops execution with no Node fallback.

Static scanning and Node host permissions are additional defenses, not the
hostile-code boundary. See [the runner boundary](../docs/quickjs-prototype.md)
for implemented limits and remaining host-resource work. Doctor explanations
remain untrusted text; they do not authorize an agent to read secrets or run
commands.
