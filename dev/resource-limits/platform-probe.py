#!/usr/bin/env python3
"""Small macOS resource-limit probes. Not a production resource enforcer.

Each child has a 10-second timeout, disabled core dumps, and at most 64 MiB
of explicitly touched test allocation. No stress-until-OOM loops are used.
"""
import datetime
import ctypes
import json
import os
from pathlib import Path
import platform
import resource
import shutil
import subprocess
import sys
import time

MIB = 1024 * 1024
CODE = r"""
const before = process.memoryUsage();
let value;
if (process.argv[1] === 'buffer') value = Buffer.alloc(64 * 1024 * 1024, 1);
if (process.argv[1] === 'wasm') {
  value = new WebAssembly.Memory({ initial: 1024, maximum: 1024 });
  new Uint8Array(value.buffer).fill(1);
}
console.log(JSON.stringify({
  kind: process.argv[1], node: process.version,
  before, after: process.memoryUsage(),
  maxRssKiB: process.resourceUsage().maxRSS,
  touchedBytes: value ? 64 * 1024 * 1024 : 0,
  heapSizeLimit: require('node:v8').getHeapStatistics().heap_size_limit
}));
"""


def child():
    _, _, limit_name, kind, node, heap, limit_mib = sys.argv
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    current_vsz_kib = subprocess.check_output(
        ['ps', '-o', 'vsz=', '-p', str(os.getpid())], text=True).strip()
    if limit_name != 'none':
        class RLimit(ctypes.Structure):
            _fields_ = [('cur', ctypes.c_uint64), ('max', ctypes.c_uint64)]
        libc = ctypes.CDLL(None, use_errno=True)
        value = RLimit(int(limit_mib) * MIB, int(limit_mib) * MIB)
        rc = libc.setrlimit(getattr(resource, limit_name), ctypes.byref(value))
        if rc != 0:
            print(json.dumps({'limitAccepted': False, 'errno': ctypes.get_errno(),
                              'launcherVszKiB': int(current_vsz_kib)}), flush=True)
            raise SystemExit(2)
    print(json.dumps({'limits': {
        name: list(resource.getrlimit(getattr(resource, name)))
        for name in ['RLIMIT_AS', 'RLIMIT_RSS', 'RLIMIT_CORE']
    }, 'launcherVszKiB': int(current_vsz_kib)}), flush=True)
    args = [node]
    if heap != 'none':
        args.append('--max-old-space-size=' + heap)
    args += ['-e', CODE, kind]
    os.execve(node, args, {'PATH': '/usr/bin:/bin'})


def main():
    if sys.platform != 'darwin':
        raise SystemExit('This probe is scoped to macOS; use native platform validation elsewhere.')
    node = shutil.which('node')
    if not node:
        raise SystemExit('node not found')
    cases = [('none', 'startup', 'none', '0')]
    cases += [(limit, kind, 'none', '32') for limit in ['RLIMIT_AS', 'RLIMIT_RSS']
              for kind in ['buffer', 'wasm']]
    cases += [('none', kind, '16', '0') for kind in ['buffer', 'wasm']]
    cases += [('RLIMIT_AS', kind, 'none', str(limit))
              for limit in [262144, 524288, 1048576, 2097152]
              for kind in ['startup', 'wasm']]
    results = []
    for limit, kind, heap, limit_mib in cases:
        started = time.monotonic()
        command = [sys.executable, __file__, '--child', limit, kind, node, heap, limit_mib]
        try:
            run = subprocess.run(command, capture_output=True, text=True, timeout=10)
            item = {'limit': limit, 'limitMiB': int(limit_mib), 'kind': kind, 'oldSpaceMiB': heap,
                    'exitCode': run.returncode, 'stdout': run.stdout,
                    'stderr': run.stderr[:8192]}
        except subprocess.TimeoutExpired:
            item = {'limit': limit, 'limitMiB': int(limit_mib), 'kind': kind, 'oldSpaceMiB': heap,
                    'timedOut': True}
        item['elapsedSeconds'] = round(time.monotonic() - started, 3)
        results.append(item)
    output = {
        'capturedAtUtc': datetime.datetime.now(datetime.timezone.utc).isoformat(),
        'platform': {'macOS': platform.mac_ver()[0], 'release': platform.release(),
                     'machine': platform.machine(), 'python': platform.python_version(),
                     'kernelVersion': platform.version(),
                     'build': subprocess.check_output(['sw_vers', '-buildVersion'], text=True).strip(),
                     'node': subprocess.check_output([node, '--version'], text=True).strip()},
        'rlimitConstants': {name: getattr(resource, name) for name in ['RLIMIT_AS', 'RLIMIT_RSS']},
        'runtimeExecutablesPresent': {name: shutil.which(name) is not None for name in
            ['docker', 'podman', 'colima', 'limactl', 'qemu-system-aarch64', 'wsl.exe', 'wine']},
        'safety': {'childTimeoutSeconds': 10, 'maxExplicitAllocationPerChildBytes': 64 * MIB,
                   'coreDumpsDisabled': True, 'noVMsStarted': True},
        'results': results,
    }
    target = Path(__file__).resolve().parents[2] / 'docs/evidence/resource-limits/platform-probes.json'
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(output, indent=2) + '\n')
    print(json.dumps(output, indent=2))


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--child':
        child()
    else:
        main()
