import {URL} from "node:url";
import { src } from "./fn-audit-loader.mjs";
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
// Only the Python extractor runs. A TS parser call here would fail.
registerHooks({resolve(s,c,n){return s==="typescript"?{shortCircuit:true,url:"data:text/javascript,export default {}"}:n(s,c)}});
const {extractPythonTags}=await import(new URL("repomap.ts",src));
const {createPythonEnv}=await import(new URL("python-env.ts",src));
const {workerPython}=await import(new URL("sandbox.ts",src));
const root=mkdtempSync(join(tmpdir(),"fn-python-"));
try {
  const repo=join(root,"repo"), venv=join(root,"venv"), trap=join(root,"python3");
  mkdirSync(repo);
  const originalPath=process.env.PATH;
  writeFileSync(join(repo,"app.py"),"def feature(): pass\n");
  writeFileSync(trap,'#!/bin/sh\ntouch '+root+'/leaked\n',{mode:0o700});
  assert.deepEqual(await extractPythonTags(repo,["app.py"],trap),[]);
  assert(!existsSync(join(root,"leaked")));
  const tags=await extractPythonTags(repo,["app.py"]);
  assert.equal(tags[0]?.name,"feature");
  assert.equal((await workerPython(["-c","compile('a == 1', '<when>', 'eval')"],repo)).exitCode,0);
  console.log("PASS isolated AST parsing, rule compilation, interpreter substitution refused");
  try {
    assert.equal((await createPythonEnv(venv)).venvDir,venv);
    console.log("PASS venv with pip");
  } catch(e) {
    assert.match(e.message,/worker venv initialization failed/);
    console.log("venv with pip unavailable, refused:",e.message);
    assert(!existsSync(venv));
    mkdirSync(venv);
    assert.equal((await workerPython(["-m","venv","--without-pip",venv],venv)).exitCode,0);
    console.log("PASS isolated stdlib venv only");
  }
  assert.equal(process.env.PATH,originalPath);
  const pipeline=readFileSync(new URL("pipeline.ts",src),"utf8");
  // FNXC:AutonomousRunSandbox 2026-12-22-03:08: the pipeline calls the differential runner again; the runner itself may start the driver only through runSandboxed.
  assert.doesNotMatch(pipeline,/activatePythonEnv|runProcess\(/);
  const runner=readFileSync(new URL("differential/runner.ts",src),"utf8");
  assert.match(runner,/runSandboxed\(/);
  assert.doesNotMatch(runner,/runProcess|child_process|execFile|spawn\(/);
  console.log("PASS controller PATH unchanged, no raw process call in pipeline, differential driver only via runSandboxed");
}finally{rmSync(root,{recursive:true,force:true})}
