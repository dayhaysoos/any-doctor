#!/usr/bin/env python3
"""Bounded calibration of the current runner; no production changes.
Run: python3 dev/resource-limits/measure.py --suite calibration
RSS sampling is a benchmark guard and a lower-bound measurement, NOT a hard OS limit.
"""
import argparse, datetime, hashlib, json, os, pathlib, resource, selectors, shutil
import signal, subprocess, tempfile, time

REPO = pathlib.Path(__file__).resolve().parents[2]
OUT = REPO / 'docs/evidence/resource-limits'
MIB = 1024 * 1024
DOCTORS = ['async', 'convex', 'deepgram', 'effect-v4-kitlangton', 'openrouter', 'slop']

def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def code_manifest():
    paths = list((REPO/'src').rglob('*')) + list((REPO/'bin').rglob('*')) + list((REPO/'doctors').rglob('*'))
    paths += [REPO/'package.json', REPO/'package-lock.json', REPO/'test/fixtures/bundled-node-baseline.json']
    return {str(p.relative_to(REPO)): digest(p) for p in paths if p.is_file()}

def group_stats(pgid, known=None):
    # Count detached analysis workers and their descendants, not only the CLI PGID.
    # Store metrics only: no process arguments or environment values.
    known = known if known is not None else set()
    rows = [tuple(map(int, line.split())) for line in subprocess.check_output(
        ['ps', '-axo', 'pid=,ppid=,pgid=,rss='], text=True).splitlines()]
    members = {pid for pid, ppid, group, rss in rows if group == pgid or pid in known}
    while True:
        expanded = members | {pid for pid, ppid, group, rss in rows if ppid in members}
        if expanded == members: break
        members = expanded
    known.update(members)
    return [(pid, rss * 1024) for pid, ppid, group, rss in rows if pid in members]

def run_job(node, job, scratch, timeout=45, rss_limit=1536*MIB, heap_mib=512):
    config = scratch/(job['id']+'.json'); config.write_text(json.dumps(job))
    command = [node, '--max-old-space-size='+str(heap_mib), str(REPO/'dev/resource-limits/measure-worker.mjs'), str(config)]
    env = {k:v for k,v in os.environ.items() if k in ['PATH','TMPDIR','TMP','TEMP','SystemRoot']}
    def no_core(): resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    start = time.monotonic()
    p = subprocess.Popen(command, cwd=REPO, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         start_new_session=True, preexec_fn=no_core)
    sel = selectors.DefaultSelector()
    for stream in [p.stdout,p.stderr]: os.set_blocking(stream.fileno(), False); sel.register(stream, selectors.EVENT_READ)
    buffers = {p.stdout:bytearray(), p.stderr:bytearray()}
    peaks = {'groupRssBytes':0, 'parentRssBytes':0, 'childRssBytes':0, 'processCount':0}
    samples=[]; stopped=None; next_sample=0; known=set()
    def kill_tree():
        members=group_stats(p.pid, known)
        try: os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError: pass
        for pid,_ in members:
            try: os.kill(pid, signal.SIGKILL)
            except ProcessLookupError: pass
    def stop(reason):
        nonlocal stopped
        if stopped is None:
            stopped=reason
            kill_tree()
    while p.poll() is None or sel.get_map():
        elapsed=time.monotonic()-start
        if elapsed>timeout: stop('external-wall-time')
        if elapsed>=next_sample:
            members=group_stats(p.pid, known)
            total=sum(r for _,r in members); parent=sum(r for pid,r in members if pid==p.pid)
            peaks['groupRssBytes']=max(peaks['groupRssBytes'],total)
            peaks['parentRssBytes']=max(peaks['parentRssBytes'],parent)
            peaks['childRssBytes']=max(peaks['childRssBytes'],total-parent)
            peaks['processCount']=max(peaks['processCount'],len(members))
            samples.append([round(elapsed,3),total,parent,len(members)])
            if total>rss_limit: stop('external-sampled-rss')
            next_sample=elapsed+0.1
        for key,_ in sel.select(0.02):
            data=os.read(key.fd,65536)
            if not data: sel.unregister(key.fileobj); continue
            buffers[key.fileobj].extend(data)
            if len(buffers[key.fileobj])>MIB: stop('external-output')
        if elapsed>timeout+5: break
    try: p.wait(timeout=3)
    except subprocess.TimeoutExpired: stop('cleanup-timeout'); p.wait(timeout=3)
    remaining=group_stats(p.pid, known)
    if remaining:
        kill_tree()
    for _ in range(20):
        after_cleanup=group_stats(p.pid, known)
        if not after_cleanup: break
        time.sleep(0.05)
    stdout=buffers[p.stdout].decode('utf8','replace'); stderr=buffers[p.stderr].decode('utf8','replace')
    try: result=json.loads(stdout)
    except ValueError: result=None
    row={'id':job['id'],'kind':job['kind'],'repeat':job.get('repeat',0),'sourceFiles':job['sourceFiles'],
         'sourceBytes':job['sourceBytes'],'node':node,'parallel':job.get('parallel',False),
         'wallMs':round((time.monotonic()-start)*1000,1),'exit':p.returncode,'stop':stopped,
         'peaks':peaks,'result':result,'stderr':stderr[:4000],'remainingProcessesBeforeCleanup':len(remaining),
         'remainingProcessesAfterCleanup':len(after_cleanup),
         'samples':samples}
    print(json.dumps({k:v for k,v in row.items() if k not in ['samples','stderr']}),flush=True)
    return row

def create_sources(root,n,size=0):
    root.mkdir(); total=0
    for i in range(n):
        directory=root/f'd{i//1000:03}'; directory.mkdir(exist_ok=True)
        source=f'export const value{i} = {i} + 1;\n'
        if size: source += '//'+('x'*max(0,size-len(source)-3))+'\n'
        (directory/f'f{i:06}.ts').write_text(source); total+=len(source.encode())
    return total

def make_graph(root,n):
    total=create_sources(root,n)
    first=root/'d000/f000000.ts'; last=root/f'd{(n-1)//1000:03}/f{n-1:06}.ts'
    source=last.read_text()+f'import {{ value0 }} from "../d000/f000000";\nconsole.log(value0);\n'
    total+=len(source)-len(last.read_text());last.write_text(source)
    return total

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--suite',choices=['smoke','calibration','graph-validation','concurrency'],default='smoke')
    ap.add_argument('--heap-mib',type=int,choices=[512,1024],default=512)
    ap.add_argument('--node',default=shutil.which('node'));args=ap.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    before=code_manifest()
    evidence={'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'suite':args.suite,
      'head':subprocess.check_output(['git','rev-parse','HEAD'],cwd=REPO,text=True).strip(),
      'platform':subprocess.check_output(['sw_vers'],text=True),'arch':os.uname().machine,
      'node':subprocess.check_output([args.node,'--version'],text=True).strip(),
      'machineMemoryBytes':int(subprocess.check_output(['sysctl','-n','hw.memsize'])),
      'guards':{'parentOldSpaceMiB':args.heap_mib,'sampledGroupRssMiB':1536,'sampleIntervalMs':100,'wallSecondsPerJob':45,'outputBytesPerStream':MIB},
      'caveats':['Sampled summed RSS includes shared pages and can miss peaks; guard is not kernel enforcement.',
                 'Fresh processes per job; filesystem cache is warm after fixture creation; no cold-disk claim.',
                 'Parent old-space flag is a harness safeguard; doctor loader flags and limits are unchanged.',
                 'Only own source files and deterministic synthetic inputs; no secrets or unrelated repositories.'],
      'codeSha256':before,'dependencies':{},'runs':[]}
    for name in ['effect','typescript','quickjs-emscripten','@ast-grep/cli','oxc-parser']:
        evidence['dependencies'][name]=json.loads((REPO/'node_modules'/name/'package.json').read_text())['version']
    output=OUT/(args.suite+'-'+evidence['node']+('-heap'+str(args.heap_mib) if args.suite=='graph-validation' else '')+'.json')
    with tempfile.TemporaryDirectory(prefix='any-doctor-calibration-') as tmp:
        scratch=pathlib.Path(tmp);jobs=[]
        def add(kind,target,source_files,source_bytes,programs,repeats=1,**kwargs):
            for repeat in range(repeats):
                jobs.append(dict(id=f'{kind}-{source_files}-{repeat}',kind=kind,target=str(target),sourceFiles=source_files,
                                 sourceBytes=source_bytes,programs=[str(p) for p in programs],repeat=repeat,**kwargs))
        sample=REPO/'fixtures/sample-app';sample_files=[p for p in sample.rglob('*') if p.is_file()]
        programs=[REPO/'doctors'/(d+'.mjs') for d in DOCTORS]
        if args.suite in ['smoke','calibration']:
            add('bundled-sample-sequential',sample,len(sample_files),sum(p.stat().st_size for p in sample_files),programs,baseline=True)
            add('bundled-sample-pool4',sample,len(sample_files),sum(p.stat().st_size for p in sample_files),programs,
                repeats=1 if args.suite=='smoke' else 3,baseline=True,parallel=True)
        sources={
          'inventory':'const files=ctx.files.list(); const count=files.length;',
          'read':'const files=ctx.files.list(); let count=0; for(const file of files){ctx.files.read(file);count++;}',
          'search':'const count=ctx.search.pattern("$X + 1").length;',
          'graph':'const r=ctx.analysis.consumers("d000/f000000.ts"); const count=r.coverage.inventory.files.length; const crossFileEdge=r.exports.some(e=>e.evidence.some(v=>v.kind==="runtime" && v.file!=="d000/f000000.ts"));',
        }
        doctors={}
        for name,body in sources.items():
            doctor=scratch/(name+'.mjs')
            doctor.write_text('export const meta={id:"measure-'+name+'",description:"Synthetic resource measurement",severity:"info"};\n'
                +'export async function doctor(ctx){'+body+'ctx.report.finding({file:"d000/f000000.ts",line:1,message:JSON.stringify({count'
                +(',crossFileEdge' if name=='graph' else '')+'})});}')
            doctors[name]=doctor
        for n in ([] if args.suite in ['graph-validation','concurrency'] else [1000] if args.suite=='smoke' else [1000,10000,100000]):
            target=scratch/f'files-{n}';size=create_sources(target,n)
            for kind in ['inventory','read','search']:
                add(kind,target,n,size,[doctors[kind]],repeats=1 if args.suite=='smoke' else 2,synthetic=True,expectedCount=n)
        for n in ([] if args.suite=='concurrency' else [10000] if args.suite=='graph-validation' else [100] if args.suite=='smoke' else [1000,5000,10000]):
            target=scratch/f'graph-{n}';size=make_graph(target,n)
            add('graph',target,n,size,[doctors['graph']],repeats=1 if args.suite=='smoke' else 2,synthetic=True,expectedCount=n,graph=True)
        if args.suite=='calibration':
            for assignments in [100,1000]:
                dense=scratch/f'convex-{assignments}';dense.mkdir()
                source='import {query} from "./_generated/server";\nquery({args:{},handler:async ctx=>{\nlet builder=ctx.db.query("rows");\n'+'builder=builder.filter(q=>q.eq(q.field("x"),1));\n'*assignments+'await builder.collect();\n}});\n'
                (dense/'entry.ts').write_text(source)
                add(f'convex-{assignments}-assignments',dense,1,len(source.encode()),[REPO/'doctors/convex.mjs'],repeats=2)
            large=scratch/'larger-files';size=create_sources(large,1000,16384)
            add('read-16KiB',large,1000,size,[doctors['read']],repeats=2,synthetic=True,expectedCount=1000)
        if args.suite in ['calibration','concurrency']:
            real=scratch/'any-doctor-source';real.mkdir();shutil.copytree(REPO/'src',real/'src')
            for file in ['package.json','tsconfig.json']:shutil.copy2(REPO/file,real/file)
            files=[p for p in real.rglob('*') if p.is_file()]
            for concurrency in ([1,2,4] if args.suite=='concurrency' else [1,4]):
                add('bundled-real-'+('pool'+str(concurrency) if concurrency>1 else 'sequential'),real,len(files),sum(p.stat().st_size for p in files),programs,
                    repeats=2,parallel=concurrency>1,concurrency=concurrency)
        for job in jobs:
            evidence['runs'].append(run_job(args.node,job,scratch,heap_mib=args.heap_mib))
            output.write_text(json.dumps(evidence,indent=2)+'\n')
    evidence['productionUnchanged']=before==code_manifest()
    output.write_text(json.dumps(evidence,indent=2)+'\n')
    assert evidence['productionUnchanged']
    print('Evidence: '+str(output),flush=True)

if __name__=='__main__':main()
