// Diagnostic observer only. Leaves runner behavior and budgets unchanged.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { SEARCH_REQUEST, SEARCH_RESULT } from '../../bin/contract.js';

export function observeTransport() {
  const spawn = childProcess.spawn, byteLength = Buffer.byteLength;
  const rows = [];
  let active;
  Buffer.byteLength = function(value, ...args) {
    const size = byteLength.call(Buffer, value, ...args);
    if (active && typeof value === 'string' && value.startsWith('{')) {
      const caller = new Error().stack?.split('\n')[2] ?? '';
      if (caller.includes('/bin/runner.js:')) {
        const bytes = size + byteLength(SEARCH_RESULT) + 1;
        active.candidateResponseBytes += bytes;
        active.responseCount++;
        active.lastResponseBytes = bytes;
        if (bytes > active.maxResponseBytes) {
          active.maxResponseBytes = bytes;
          active.largestResponseRequest = active.lastRequest;
        }
      }
    }
    return size;
  };
  childProcess.spawn = function(command, args, options) {
    const child = spawn.call(this, command, args, options);
    const index = args?.findIndex(arg => typeof arg === 'string' && arg.endsWith('/doctor-loader.mjs')) ?? -1;
    if (index < 0 || !child.stdio[3]) return child;
    const row = { doctor: path.basename(args[index+1]), requestBytes: 0, requestCount: 0,
      candidateResponseBytes: 0, forwardedResponseBytes: 0, responseCount: 0, maxResponseBytes: 0,
      lastResponseBytes: 0, operationCounts: {} };
    rows.push(row);
    let pending = '';
    child.stdio[3].on('data', chunk => {
      active = row;
      row.requestBytes += chunk.length;
      pending += chunk.toString('utf8');
      if (pending.length > 1024*1024) { pending=''; row.telemetryFrameDropped=true; return; }
      let nl;
      while ((nl=pending.indexOf('\n'))>=0) {
        const line=pending.slice(0,nl); pending=pending.slice(nl+1);
        if (!line.startsWith(SEARCH_REQUEST)) continue;
        try {
          const req=JSON.parse(line.slice(SEARCH_REQUEST.length));
          row.lastRequest={op:req.op,kind:req.kind,file:req.file};
          const kind=req.kind ?? req.op;
          row.operationCounts[kind]=(row.operationCounts[kind]??0)+1;
          row.requestCount++;
        } catch { row.telemetryParseError=true; }
      }
    });
    const write=child.stdin.write;
    child.stdin.write=function(chunk,...rest) {
      row.forwardedResponseBytes += typeof chunk==='string' ? byteLength(chunk) : chunk.length;
      active=undefined;
      return write.call(this,chunk,...rest);
    };
    child.on('close',()=>{if(active===row)active=undefined;});
    return child;
  };
  syncBuiltinESMExports();
  return {rows,restore(){childProcess.spawn=spawn;Buffer.byteLength=byteLength;syncBuiltinESMExports();}};
}
