#!/usr/bin/env python3
"""Read-only workload measurement of an explicitly selected existing project.
Uses bundled doctors, not project-supplied executable config. Stores metrics only.
"""
import sys
sys.dont_write_bytecode = True
import argparse, collections, datetime, hashlib, json, pathlib, shutil, subprocess, tempfile
from measure import REPO, OUT, MIB, DOCTORS, code_manifest, run_job

def git(target,*args):
    return subprocess.check_output(['git','-C',str(target),*args],text=True).strip()

def inventory(node,target):
    code="""
import {inventory} from './bin/file-scope.js';
import fs from 'node:fs'; import path from 'node:path';
const root=process.argv[1];
const rows=inventory(root,['.ts','.tsx','.js','.jsx','.mjs','.mts','.cts','.cjs','.json']).files;
console.log(JSON.stringify(rows.map(r=>({...r,bytes:fs.statSync(path.join(root,r.file)).size}))));
"""
    return json.loads(subprocess.check_output([node,'--input-type=module','-e',code,str(target)],cwd=REPO,text=True,timeout=15))

def fingerprints(target,rows):
    return {r['file']:hashlib.sha256((target/r['file']).read_bytes()).hexdigest() for r in rows}

def main():
    ap=argparse.ArgumentParser();ap.add_argument('target',type=pathlib.Path)
    ap.add_argument('--node',default=shutil.which('node'))
    ap.add_argument('--concurrency',type=int,nargs='+',choices=[1,2,4],default=[1,2,4])
    ap.add_argument('--doctor',choices=DOCTORS)
    ap.add_argument('--trace-transport',action='store_true')
    ap.add_argument('--label',default='',choices=['','supervised','batched','batched-initial','batched-second'])
    ap.add_argument('--repeats',type=int,choices=[1,2],default=1)
    args=ap.parse_args();target=args.target.resolve(strict=True)
    before=code_manifest(); rows=inventory(args.node,target); hashes=fingerprints(target,rows)
    directories={}
    for r in rows:
        name=r['file'].split('/')[0];directories.setdefault(name,{'files':0,'bytes':0})
        directories[name]['files']+=1;directories[name]['bytes']+=r['bytes']
    metadata={'createdAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),
      'target':str(target),'targetHead':git(target,'rev-parse','HEAD'),
      'targetBranch':git(target,'branch','--show-current'),'targetStatusBefore':git(target,'status','--porcelain'),
      'analysisInventoryFiles':len(rows),'analysisInventoryBytes':sum(r['bytes'] for r in rows),
      'roles':dict(collections.Counter(r['role'] for r in rows)), 'directories':directories,
      'sourceInventorySha256':hashes,'codeSha256':before,'node':subprocess.check_output([args.node,'--version'],text=True).strip(),
      'guards':{'parentOldSpaceMiB':1024,'sampledGroupRssMiB':1536,'wallSecondsPerJob':210,'sampleIntervalMs':100},
      'note':'Actual checkout, existing default scope. JSON and reference evidence included. Results contain counts/hashes, no finding text. Fresh parent per cohort; 30-second guest-active allowance, with host waiting excluded. RSS includes sampled descendants across process groups.',
      'runs':[]}
    suffix=('-'+args.label if args.label else '')+('-'+args.doctor if args.doctor else '')+('-transport' if args.trace_transport else '')
    output=OUT/(target.name+suffix+'-'+metadata['node']+'.json');OUT.mkdir(parents=True,exist_ok=True)
    names=[args.doctor] if args.doctor else DOCTORS
    with tempfile.TemporaryDirectory(prefix='any-doctor-project-measure-') as tmp:
        scratch=pathlib.Path(tmp)
        for concurrency in args.concurrency:
            for repeat in range(args.repeats):
                job={'id':f'{target.name}{suffix}-pool{concurrency}-{repeat}','kind':f'existing-project-pool{concurrency}',
                     'target':str(target),'sourceFiles':len(rows),'sourceBytes':metadata['analysisInventoryBytes'],
                     'programs':[str(REPO/'doctors'/(name+'.mjs')) for name in names],
                     'repeat':repeat,'parallel':concurrency>1,'concurrency':concurrency,'reportProgress':True,
                     'traceTransport':args.trace_transport}
                metadata['runs'].append(run_job(args.node,job,scratch,timeout=210,heap_mib=1024))
                output.write_text(json.dumps(metadata,indent=2)+'\n')
    after_rows=inventory(args.node,target)
    metadata['sourceInventoryUnchanged']=rows==after_rows and hashes==fingerprints(target,after_rows)
    metadata['targetStatusAfter']=git(target,'status','--porcelain')
    metadata['targetHeadAfter']=git(target,'rev-parse','HEAD')
    metadata['productionUnchanged']=before==code_manifest()
    output.write_text(json.dumps(metadata,indent=2)+'\n')
    assert metadata['productionUnchanged']
    print(json.dumps({'evidence':str(output),'sourceInventoryUnchanged':metadata['sourceInventoryUnchanged'],
                      'targetGitStatusUnchanged':metadata['targetStatusBefore']==metadata['targetStatusAfter']}),flush=True)

if __name__=='__main__':main()
