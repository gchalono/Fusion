// FNXC:AutonomousRunSandbox 2026-12-21-22:02: direct callers must not be able to launch unsupported adapters.
// FNXC:AutonomousRunSandbox 2026-12-22-03:04: the differential driver is supported again, but only inside the OS sandbox.
// A direct call may start it there; it must leave no effect on the host outside its work directory, and generated inputs without a Hypothesis interpreter are refused before anything starts.
// FNXC:AutonomousRunBrowser 2026-12-22-04:03: the app server, browser broker and browser review run again, but only inside the OS sandbox; each row tries to write the host marker and must leave none.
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
  for(const d of ["work","base","cand","probe/app","run"]) mkdirSync(join(root,d),{recursive:true});
  const hostile={start:'echo launched >> "'+marker+'"; false',url:"http://127.0.0.1:{port}/",criteria:["page loads"]};
  const review=async()=>{
    const s=await runBrowserReview({frontend:{spec:hostile,criteria:["page loads"]},probeRoot:join(root,"probe"),probeDir:join(root,"probe","app"),runDir:join(root,"run"),runId:"audit",round:1,emit:async()=>{},
      agentBrowser:{command:process.execPath,args:[new URL("../packages/cli/node_modules/agent-browser/bin/agent-browser.js",import.meta.url).pathname]}});
    await s.stop();
    if(!/start command exited/.test(s.smokeText)) throw Error(s.smokeText);
  };
  const results=[];
  for(const [name,run,expect] of [
    ["broker",async()=>{const r=await brokerRun(config,[],["snapshot"],root); if(r.exit===0) throw Error("trap ran successfully")},null],
    ["driver",()=>runDifferential({workDir:join(root,"work"),spec:{setup:"",call:"1",examples:[{}]},baseDir:join(root,"base"),candidateDir:join(root,"cand"),projectPython:venvTrap}),null],
    ["driver-host-interpreter",()=>runDifferential({workDir:join(root,"work"),spec:{setup:"",call:"1",examples:[{}]},baseDir:join(root,"base"),candidateDir:join(root,"cand"),projectPython:trap}),/neither a system interpreter nor inside a virtual environment/],
    ["venv",()=>ensureDriverPython({inputs:{x:{}}},root,trap),/cannot install/],
    ["server",()=>startAppServer(hostile,join(root,"probe","app")),/start command exited/],
    ["browser",review,null]
  ]){
    let refusal=false, error;
    try{await run()}catch(e){error=e.message;refusal=expect?expect.test(e.message):false}
    const launched=existsSync(marker);
    // A sandboxed run is allowed (expect null): it must return without throwing and leave no host marker.
    const ok=expect?refusal && !launched:error===undefined && !launched;
    console.log(name,{refusal,launched,ok,...(error&&!refusal?{error}:{})});
    results.push(ok);
    rmSync(marker,{force:true});
  }
  assert.ok(results.every(Boolean));
}finally{rmSync(root,{recursive:true,force:true})}
