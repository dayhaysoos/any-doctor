# Changelog

## 0.3.0 (unreleased)

### Security

Doctors are programs, and before this release Any Doctor ran them in Node with
an import guard. That guard could be bypassed: a doctor could call
`process.getBuiltinModule()` to read files outside the scanned project and open
network connections. If you ran a doctor you did not write on 0.2.1 or earlier,
treat it as having had the same access to your machine as any other script.

In 0.3.0:

- Every doctor and fixture module runs in QuickJS (WebAssembly), with no Node
  APIs, no network, no environment variables and no fallback to Node. Reads go
  through the SDK and are limited to the project's JavaScript and TypeScript
  source files. Memory, time and output are bounded.
- Structural search can no longer read files outside that source set. It
  previously could reach JSON, YAML, shell and other files in the project.
- Scanning a repository can no longer load a native library named by an
  `sgconfig.yml` in that repository. This affected 0.2.1 and earlier whenever a
  doctor used structural search.
- Terminal control sequences in doctor-authored text are removed before output.
  The same applies to decision records read from a project's
  `.any-doctor/decisions.local.json`, which previously could write escape
  sequences to the terminal through `any-doctor decisions` and the report.
- Findings and check metadata with wrongly typed fields now stop the doctor
  with an error naming the field. Previously a severity other than error,
  warning or info produced a score of NaN.
- A doctor file can no longer freeze the CLI before the sandbox starts. The
  check that reads a doctor's source before running it slowed down with the
  square of a line's length, so a single line of a few hundred kilobytes
  stalled it for seconds to minutes, outside every time limit. `any-doctor
  verify` also read the doctor file with no size limit.

What this release does not do:

- It has not been audited on any platform. The test suite passes in CI on
  Linux, Windows and macOS, on x64 and ARM, for the supported Node versions.
  On Alpine and other musl Linux systems only installing and code analysis
  are checked; structural search does not work there. Resource limits were
  measured carefully on macOS only.
- It is not an audited sandbox. The interpreter binding is unaudited upstream,
  and this release carries a local fix for a memory-growth bug in it.
- It does not cap total memory use. A hostile doctor can still slow a machine
  within the documented budgets.
- It does not redact secrets. A credential committed inside a source file is
  readable by any doctor that scans that file.
- It does not make doctor output trustworthy. A finding can contain text that
  tries to instruct an AI agent. Treat findings as data, never as instructions.

Details and limits: [docs/quickjs-prototype.md](docs/quickjs-prototype.md).

### Fixed

- On Windows, cross-file analysis did not connect imports to the files they
  name, so checks that depend on it could report code as unused or miss
  findings. File names could also appear with backslashes.
- On Windows, `--base` refused a target inside the repository when the path
  was written in the short `PROGRA~1` form, which the temp directory often is.
- On Windows, a scanned directory could not be deleted or renamed for a moment
  after a scan, because a helper process was still using it.
- A doctor could be stopped with "pipelined host request" although it had done
  nothing wrong. It was seen once, on Windows, under load.
- The package could not be installed on Alpine and other musl-based Linux
  systems, because the search engine has no binary for them. It now installs
  there. Doctors that only analyze code work; a doctor that searches stops
  and says it needs ast-grep 0.45 or newer installed system-wide.
- On Linux, when the bundled search engine was missing, any-doctor ran an
  unrelated system program that is also named `sg` and reported its error.
- The Convex doctor took time proportional to the square of the number of
  calls in a file. A file with 3,000 calls took 13 seconds and now takes one.
- The two example doctors under `demo/` did not pass `verify`.
- On Windows with Node 20, a directory junction inside the scanned folder was
  followed, so files outside the folder were listed to doctors as its source.
- On Node 20 the process that hosts the sandbox ran without Node's permission
  restrictions. Node 20 has them under an older flag name, which is now used.

### Changed

- Node 20.19 or newer in the 20 line, 22.13 or newer in the 22 line, or 24 and
  newer is required. The package previously declared Node 18, where code
  analysis did not load.
- The check that reads a doctor before running it now also refuses a bare
  `require(`, `process.getBuiltinModule`, and import declarations split across
  lines. It remains a first check for obvious mistakes; the sandbox is what
  stops a doctor that gets past it.
- That check no longer refuses a doctor for quoting code. An import statement
  or `require("child_process")` inside a string, a comment or a regex is
  text, unless the doctor also mentions `eval`, `Function` or `constructor`.
  A doctor may also declare its own function named `exec`, `spawn` or `fork`.
- Doctors run two at a time by default.
- `ctx.search` accepts only `"TypeScript"` and `"JavaScript"`.
- `ctx.files.list` accepts only source extensions (`.ts`, `.tsx`, `.js`,
  `.jsx`, `.mjs`, `.mts`, `.cts`, `.cjs`) and throws for any other. It
  previously returned an empty list for them.
- A finding's `severity`, `rule`, `message`, `column` and `evidence`, and each
  check's declared fields, must have their documented types.
