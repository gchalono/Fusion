// FNXC:AutonomousRunSandbox 2026-12-21-22:02: direct callers must not be able to launch unsupported adapters.
import {src} from "./fn-audit-loader.mjs";
import {registerHooks} from "node:module";
import {mkdtempSync,writeFileSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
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
  const results=[];
  for(const [name,run] of [
    ["broker",()=>brokerRun(config,[],["snapshot"],root)],
    ["driver",()=>runDifferential({workDir:root,spec:{},baseDir:root,candidateDir:root,projectPython:trap})],
    ["venv",()=>ensureDriverPython({inputs:{x:{}}},root,trap,trap)],
    ["server",()=>startAppServer({start:"false",url:"http://localhost:{port}"},root)],
    ["browser",()=>runBrowserReview({})]
  ]){
    let refusal=false;
    try{await run()}catch(e){refusal=/disabled.*isolat/.test(e.message)}
    const launched=existsSync(marker);
    console.log(name,{refusal,launched});
    results.push(refusal && !launched);
    rmSync(marker,{force:true});
  }
  assert.ok(results.every(Boolean));
}finally{rmSync(root,{recursive:true,force:true})}
