// FNXC:AutonomousRunSandbox 2026-12-21-22:02: direct callers must not be able to launch unsupported adapters.
// FNXC:AutonomousRunSandbox 2026-12-22-03:04: the differential driver is supported again, but only inside the OS sandbox.
// A direct call may start it there; it must leave no effect on the host outside its work directory, and generated inputs without a Hypothesis interpreter are refused before anything starts.
import {src} from "./fn-audit-loader.mjs";
import {registerHooks} from "node:module";
import {mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {URL} from "node:url";
import assert from "node:assert/strict";
registerHooks({resolve(s,c,n){return s==="@fusion/core"?{shortCircuit:true,url:"data:text/javascript,export function superviseSpawn(){throw Error('unexpected server')}" }:n(s,c)}});
const {runDifferential,ensureDriverPython}=await import(new URL("differential/runner.ts",src));
const {brokerRun,startAppServer}=await import(new URL("browser.ts",src));
const {runBrowserReview}=await import(new URL("browser-review.ts",src));
const root=mkdtempSync(join(tmpdir(),"fn-adapter-"));
try{
  const trap=join(root,"test"), marker=join(root,"marker");
  writeFileSync(trap,'#!/bin/sh\necho launched >> "' +marker+'"\n',{mode:0o700});
  const config={command:trap,args:[],session:"x",socketDir:root,writableRoots:[root]};
  // A fake venv whose interpreter tries to write the host marker; inside the sandbox only the driver work directory is writable.
  const venv=join(root,"venv"); mkdirSync(join(venv,"bin"),{recursive:true}); writeFileSync(join(venv,"pyvenv.cfg"),"home = /usr/bin\n");
  const venvTrap=join(venv,"bin","python"); writeFileSync(venvTrap,'#!/bin/sh\necho launched >> "'+marker+'"\nexec /usr/bin/python3 "$@"\n',{mode:0o700});
  for(const d of ["work","base","cand"]) mkdirSync(join(root,d));
  const results=[];
  for(const [name,run,expect] of [
    ["broker",()=>brokerRun(config,[],["snapshot"],root),/disabled.*isolat/],
    ["driver",()=>runDifferential({workDir:join(root,"work"),spec:{setup:"",call:"1",examples:[{}]},baseDir:join(root,"base"),candidateDir:join(root,"cand"),projectPython:venvTrap}),null],
    ["driver-host-interpreter",()=>runDifferential({workDir:join(root,"work"),spec:{setup:"",call:"1",examples:[{}]},baseDir:join(root,"base"),candidateDir:join(root,"cand"),projectPython:trap}),/neither a system interpreter nor inside a virtual environment/],
    ["venv",()=>ensureDriverPython({inputs:{x:{}}},root,trap),/cannot install/],
    ["server",()=>startAppServer({start:"false",url:"http://localhost:{port}"},root),/disabled.*isolat/],
    ["browser",()=>runBrowserReview({}),/disabled.*isolat/]
  ]){
    let refusal=false, error;
    try{await run()}catch(e){error=e.message;refusal=expect?expect.test(e.message):false}
    const launched=existsSync(marker);
    // A sandboxed driver run is allowed (expect null): it must return without throwing and leave no host marker.
    const ok=expect?refusal && !launched:error===undefined && !launched;
    console.log(name,{refusal,launched,ok,...(error&&!refusal?{error}:{})});
    results.push(ok);
    rmSync(marker,{force:true});
  }
  assert.ok(results.every(Boolean));
}finally{rmSync(root,{recursive:true,force:true})}
