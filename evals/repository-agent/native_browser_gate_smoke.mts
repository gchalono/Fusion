/**
 * FNXC:NativeBrowserGate 2026-12-20-08:29:
 * Run a trusted synthetic form through native GateNodeRunner, configured
 * command and script step. A fake store means this is a smoke, not full graph.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { GateNodeRunner } from "../../packages/engine/src/workflow-node-runners/gate-runner.js";
import { executeScriptWorkflowStep } from "../../packages/engine/src/executor/workflow-script-step.js";
import { runConfiguredCommand } from "../../packages/engine/src/executor/configured-command.js";
import type { Settings, TaskStore, TaskDetail, WorkflowIrNode, WorkflowStep } from "@fusion/core";

const [chromium,playwright] = process.argv.slice(2);
assert.ok(chromium && playwright,"trusted absolute Chromium and Playwright module paths required");
const here=dirname(fileURLToPath(import.meta.url));
const root=mkdtempSync(join(tmpdir(),"fusion-native-browser-smoke-"));
const candidate=join(root,"candidate"), authority=join(root,"authority");
const evidence=join(authority,"evidence"), scenario=join(authority,"scenario.json");
const html=`<!doctype html><html lang="en"><head><link rel="icon" href="data:,"></head>
<body><label for="item">Item</label><input id="item"><button id="save">Save</button><div id="out"></div>
<script>document.querySelector('#save').onclick=()=>document.querySelector('#out').textContent=
'Saved: '+document.querySelector('#item').value;</script></body></html>`;
try {
  mkdirSync(candidate); mkdirSync(join(candidate,".git")); mkdirSync(authority,{mode:0o700});
  mkdirSync(evidence,{mode:0o700});
  writeFileSync(scenario, JSON.stringify({steps:[{kind:"goto",path:"/"},{kind:"fill",label:"Item",value:"note"},
    {kind:"click",name:"Save"},{kind:"expectText",text:"Saved: note"}]}),{mode:0o600});
  writeFileSync(join(candidate,"index.html"),html);
  const generated=spawnSync("python3",["-B",join(here,"native_browser_config.py"),
    "--node",process.execPath,"--scenario",scenario,"--evidence",evidence,
    "--chromium",chromium,"--playwright",playwright],{encoding:"utf8",timeout:10000});
  assert.equal(generated.status,0,generated.stderr);
  const fragment=JSON.parse(generated.stdout);
  const settings=fragment.settings as Settings,node=fragment.node as WorkflowIrNode;
  const store={logEntry:async()=>undefined} as unknown as TaskStore;
  const task={id:"synthetic-static-browser",worktree:candidate} as TaskDetail;
  const controllers=new Set<AbortController>();
  let calls=0;
  const runner=new GateNodeRunner(async (current,live)=>{
    calls++;
    const now=new Date().toISOString();
    const step: WorkflowStep={id:"graph:"+current.id,name:String(current.config?.name),
      description:"",mode:"script",phase:"pre-merge",gateMode:"gate",prompt:"",
      toolMode:"readonly",scriptName:String(current.config?.scriptName),enabled:true,createdAt:now,updatedAt:now};
    const result=await executeScriptWorkflowStep({store,getRunContextFor:()=>undefined,
      registerConfiguredCommandController:(_,controller)=>{controllers.add(controller);},
      unregisterConfiguredCommandController:(_,controller)=>{controllers.delete(controller);},
      runConfiguredCommand},live,step,candidate,settings);
    return {outcome:result.success?"success":"failure",value:result.success?"passed":"failed"};
  });
  const dispatch=()=>runner.run(node,{task,context:{},signal:undefined} as never);
  assert.equal((await dispatch()).outcome,"success");
  const proofs=()=>readdirSync(evidence).map(p=>JSON.parse(readFileSync(join(evidence,p),"utf8")));
  assert.equal(proofs().length,1);
  assert.equal(proofs()[0].completed,4);
  writeFileSync(join(candidate,"index.html"),html.replace("Saved: ","Wrong: "));
  assert.equal((await dispatch()).outcome,"failure");
  assert.equal(proofs().length,2);
  assert.equal(proofs().filter(e=>e.accepted).length,1);
  assert.notEqual(proofs()[0].candidate,proofs()[1].candidate);
  writeFileSync(join(candidate,"extra.html"),"unexpected");
  assert.equal((await dispatch()).outcome,"failure");
  assert.equal(proofs().length,2);
  assert.equal(controllers.size,0);
  console.log(JSON.stringify({classification:"NATIVE_STATIC_BROWSER_SMOKE_FAKE_STORE",
    dispatches:calls,correctPassed:true,incorrectBlocked:true,scopeBlocked:true,providerRequests:0}));
} finally {rmSync(root,{recursive:true,force:true});}
