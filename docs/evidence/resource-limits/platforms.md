# Resource enforcement platform validation

Recorded 2026-10-17 America/New_York (2026-10-18 UTC). This is feasibility evidence, not a production implementation or a cross-platform security certification.

## Decision

Keep the portable supervisor, bounded data handling, QuickJS memory ceiling, and shared concurrency design. **Do not describe it as an enforced aggregate resident-memory ceiling on every supported OS.** Windows has a promising native mechanism; Linux requires usable cgroup delegation; macOS does not yet have a validated equivalent for this package. RSS sampling is useful telemetry and an emergency stop, but allocations can outrun polling.

Preserving an ordinary npm installation appears compatible with shipping a small Windows helper. It does not create missing Linux delegation or establish a macOS total-memory guarantee. Those are deployment constraints, not budget-number choices.

## Measured locally

Run: `python3 dev/resource-limits/platform-probe.py`. Raw results: [platform-probes.json](platform-probes.json). The script launches sequential children with ten-second timeouts, disables core dumps, scrubs the Node child's environment, and touches at most 64 MiB of test allocation per child. It does not stress until OOM or start a VM.

Host: macOS **26.6.2**, build **25G83**, arm64, Darwin **25.6.0**, kernel **xnu-12377.161.14~5**, Node **26.5.0**, Python **3.11.5**. These are measurements of this installation only.

| Probe | Observed result | Interpretation |
|---|---|---|
| Plain Node startup | 47.45 MiB RSS | Runtime overhead exists before analysis. |
| Node `--max-old-space-size=16`, 64 MiB filled Buffer | Completed, 112.12 MiB RSS | Old-space size is not process memory size. |
| Same flag, 64 MiB filled WASM memory | Completed, 112.02 MiB RSS | The flag does not cap WASM memory at 16 MiB. |
| `RLIMIT_AS=32 MiB` or `RLIMIT_RSS=32 MiB` before exec | `setrlimit` rejected with errno 22 (`EINVAL`) | No limit was successfully installed; this is not an ignored-limit test. |
| `RLIMIT_AS=256 GiB` before exec | Rejected with `EINVAL` | Python launcher's measured virtual size was approximately 391–392 GiB. Virtual size is not resident usage. |
| `RLIMIT_AS=512 GiB`, 1 TiB, 2 TiB before exec | Accepted; Node startup and bounded WASM allocation completed | Very large virtual-address allowances are compatible in these probes. This establishes neither a small physical-memory ceiling nor aggregate control. |

`RLIMIT_AS` and `RLIMIT_RSS` both have numeric value **5** here. They are aliases, not two independent controls. All successful Node allocation cases touched only 64 MiB, despite the large *virtual* allowance. A published XNU tag in the same kernel family, [xnu-12377.121.6, kern_resource.c](https://github.com/apple-oss-distributions/xnu/blob/xnu-12377.121.6/bsd/kern/kern_resource.c#L1560), validates an address-space limit against existing mappings; its [resource header](https://github.com/apple-oss-distributions/xnu/blob/xnu-12377.121.6/bsd/sys/resource.h) defines the alias. The exact installed `12377.161.14` tag was absent from the upstream tag listing inspected. The source corroborates, but does not replace, local measurements. Do not repeat the outdated blanket claim that macOS ignores `RLIMIT_AS`.

These tests do **not** establish that every possible native macOS mechanism is unavailable. A small supported, unprivileged helper providing an aggregate memory bound remains unproven; a per-process address-space limit is not that interface.

## Windows: documentation validated, execution untested

Job Objects can group child processes. `JOB_OBJECT_LIMIT_JOB_MEMORY` limits their total **committed virtual memory**, while `JOB_OBJECT_LIMIT_PROCESS_MEMORY` applies separately to each process. These are not identical to RSS. Memory commitments exceeding the job limit fail. Job handles support group termination and kill-on-last-handle-close. Child membership normally follows process creation; breakaway settings require care. [Job limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_limit_information), [extended memory limits](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_extended_limit_information), [process-tree behavior](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects).

Proposed integration: ship a platform/architecture-specific helper that creates the restricted job and starts workers inside it before untrusted work begins, keeps the supervisor outside, and prevents escape by unmanaged descendants. Validate nested-job environments, failure of assignment, buffer/WASM allocations, native search descendants, and supervisor death. A normal npm package could distribute the helper; this is an engineering feasibility inference, not a tested packaging result. The ordinary Node `spawn` interface does not expose job configuration. [Node child process API](https://nodejs.org/download/release/v26.5.0/docs/api/child_process.html).

## Linux: documentation validated, execution untested

Cgroup v2 `memory.max` provides group memory enforcement, including descendants. At the limit the kernel reclaims or invokes the group's OOM killer; documentation explicitly permits temporary overshoot and notes incomplete accounting coverage. Use `memory.swap.max` as a separate swap policy and consider `memory.oom.group` to avoid a half-alive analysis unit. Keep the supervisor outside the workload group. `memory.high` throttles and is not a hard cap. [Kernel memory-controller documentation](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html#memory).

An unprivileged npm command needs an accessible delegated subtree and the memory controller enabled upstream. A cgroup-capable kernel alone is insufficient. Detect capability before advertising enforcement; never silently claim a cgroup ceiling when unavailable. Install/start no system service implicitly. Validate ordinary desktop users, CI/container nesting, writable delegation, OOM events, and descendant cleanup on real Linux. [Kernel delegation requirements](https://www.kernel.org/doc/html/latest/admin-guide/cgroup-v2.html#delegation).

Per-process `RLIMIT_AS` is a different fallback: it restricts address space and can interfere with runtime reservations; it does not supply a shared process-tree memory budget. [Linux resource-limit reference](https://man7.org/linux/man-pages/man2/getrlimit.2.html).

## Portable policy and remaining gate

Node documents `--max-old-space-size` specifically as a V8 old-generation limit. It remains useful alongside application pre-allocation limits; it is not a total allocation guarantee. [Version-matched Node documentation](https://nodejs.org/download/release/v26.5.0/docs/api/cli.html#--max-old-space-sizesize-in-mib).

No Linux or Windows execution environment was used. Docker's CLI exists locally, but daemon availability was not tested and no VM/container was started. No Windows runtime executable was found by the recorded PATH checks. Consequently, platform-enforced defaults cannot yet be certified from this evidence.

Next validation gates: Windows helper proof on real Windows; delegated and non-delegated Linux tests; a macOS native control experiment against supported OS/Node versions if a candidate mechanism is selected. In all cases measure application memory separately from its enforcement mechanism. A measured workload peak is a sizing input, not a containment proof.
