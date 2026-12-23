import {src} from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {execFileSync} from "node:child_process";
import {existsSync,symlinkSync,mkdtempSync,rmSync,writeFileSync,mkdirSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
registerHooks({resolve(s,c,n){
  if(s==="typescript" || s==="@fusion/core")return {shortCircuit:true,url:"data:text/javascript,export default {};export function superviseSpawn(){throw Error('unavailable')}export function resolveGlobalDirForHome(h){return h+'/.fusion'}"};
  if(s.endsWith("/auth/custom-providers.js"))return {shortCircuit:true,url:"data:text/javascript,export function readCustomProviders(){return []}"};
  return n(s,c);
}});
const {runAutonomousTask}=await import(new URL("pipeline.ts",src));
const dir=mkdtempSync(join(tmpdir(),"fn-pipeline-"));
const repo=join(dir,"fixture");
mkdirSync(repo);
const git=(...args)=>execFileSync("git",args,{cwd:repo,encoding:"utf8"}).trim();
try{
  git("init","-q","-b","main");
  writeFileSync(join(repo,"app.py"),"import sys\nprint(int(sys.argv[1]))\n");
  git("add",".");git("-c","user.name=t","-c","user.email=t@example.org","commit","-qm","base");
  const baseCommit=git("rev-parse","HEAD");
  const task="Double the input", criterion="Return twice the argument";
  const scope={task,baseCommit,baseFiles:["app.py"],changes:{"app.py":"M"},checks:[{criterion,entry:"app.py",cases:[
    {argv:["4"],before:"4\n",expected:"8\n"},{argv:["-1"],before:"-1\n",expected:"-2\n"}
  ],property:{reference:"import sys\nprint(2*int(sys.argv[1]))\n",args:[{int:[-1000,1000]}],count:8}}]};
  const models=Object.fromEntries(["planner","coder","reviewer"].map(role=>[role,{provider:"openai",modelId:"fixture"}]));
  process.env.OPENAI_API_KEY="synthetic";
  let calls=0, wrong=false, link=false;
  globalThis.fetch=async (url,init)=>{
    const {messages}=JSON.parse(init.body);
    const system=messages[0].content;
    calls++;
    if(messages.at(-1).role==="tool") console.log("tool",messages.at(-1).content);
    let message={role:"assistant",content:"STATUS: DONE"};
    if(system.startsWith("You are the planning agent"))message.content=JSON.stringify({title:"Double",summary:"Double",steps:["edit"],files:["app.py"],acceptanceCriteria:[criterion],verifyCommand:"python3 -c 'assert True'"});
    else if(system.startsWith("You are the independent review"))message.content=JSON.stringify({verdict:"approve",summary:"reviewed",criteria:[1,2,3].map(id=>({id,met:true,evidence:"assert True"})),findings:[]});
    else if(messages.at(-1).role==="user"){
      const command=(link?"ln -s ../budget.json package.json && ":"")+"printf 'import sys\\nprint(int(sys.argv[1])*"+(wrong?"3":"2")+")\\n' > app.py";
      message={role:"assistant",content:null,tool_calls:[{id:"call1",type:"function",function:{name:"worker",arguments:JSON.stringify({command})}}]};
    }
    return Response.json({model:"fixture",usage:{prompt_tokens:20,completion_tokens:2},choices:[{message,finish_reason:message.tool_calls?"tool_calls":"stop"}]});
  };
  const options={task,repo,models,runsRoot:join(dir,"runs"),sourceScope:scope,isolatePython:false,repoMap:false,reviewMode:"static",browserReview:false,differential:false,maxReviewRounds:1,budget:{maxCostUsd:1,pricing:{inputPer1M:1,outputPer1M:2},maxOutputTokensPerCall:100}};
  const run=async (runId,opt={})=>{
    const {state}=await runAutonomousTask({...options,runId,...opt});
    console.log(runId,state.outcome,state.failureReason,state.approval?.tree,state.budget?.reservations,calls);
    return state;
  };
  const sibling=join(options.runsRoot,"sibling","repo");
  mkdirSync(sibling,{recursive:true});
  symlinkSync(sibling,join(dir,"alias"));
  for(const [id,path] of [["inside",join(sibling,"ledger")],["alias",join(dir,"alias","ledger")]]) {
    await assert.rejects(run(id,{budget:{...options.budget,ledgerPath:path},sourceScope:undefined}),/ledger must be outside/);
    assert.equal(existsSync(path),false);
  }
  const shared=join(dir,"shared");
  assert.equal((await run("pinned",{budget:{...options.budget,ledgerPath:shared},sourceScope:undefined})).outcome,"failed");
  for(const ledgerPath of [undefined,join(dir,"other")]){
    await assert.rejects(run("pinned",{budget:{...options.budget,ledgerPath}}),/ledger binding/);
  }
  assert.equal(calls,0);
  console.log("PASS sibling ledger, symlink alias and changed or missing resume ledger rejected");
  assert.equal((await run("missing",{sourceScope:undefined})).outcome,"failed");
  assert.equal(calls,0);
  const absent=await run("absent",{sourceScope:{...scope,checks:[]}});
  assert.equal(absent.outcome,"failed");assert.equal(calls,0);
  // FNXC:AutonomousRunBudget 2026-12-21-22:05: The failed planner includes a usable plan but the transport rejects the entire turn.
  const dispatch=globalThis.fetch;
  globalThis.fetch=async (...args)=>new Response(await (await dispatch(...args)).text(),{status:500});
  const failedPlan=await run("failedPlan");
  assert.equal(failedPlan.outcome,"failed");
  assert.equal(failedPlan.plan,undefined);
  assert.equal(failedPlan.approval,undefined);
  assert.equal(failedPlan.budget.reservations,1);
  assert.equal(failedPlan.budget.settled,1);
  assert.equal(calls,1);
  globalThis.fetch=dispatch;
  console.log("PASS valid plan in failed HTTP response denied, reservation closed");
  const isolationTest="sh -c 'test ! -r ../budget.json && test ! -r /etc/passwd && test -z \"$OPENAI_API_KEY\" && python3 -I -c \"import sys; sys.exit(0)\"'";
  link=true;
  const trap=await run("manifest",{installCommand:isolationTest});
  link=false;
  assert.match(trap.failureReason ?? "",/unsafe installation manifest/);
  const failedInstall=await run("failedInstall",{installCommand:"exit 125"});
  assert.match(failedInstall.failureReason ?? "",/worker installation failed/);
  assert.equal(failedInstall.approval,undefined);
  const result=await run("correct",{installCommand:isolationTest,verifyCommand:isolationTest+" && python3 -I -c 'assert True'"});
  assert.equal(result.cleanVerification.install.exitCode,0);
  assert.equal(result.outcome,"success",result.failureReason);
  assert.equal(result.budget.reservations,result.budget.settled);
  assert.equal(result.approval.tree,execFileSync("git",["rev-parse","HEAD^{tree}"],{cwd:join(result.runDir,"delivery"),encoding:"utf8"}).trim());
  // Two listed operator cases plus eight inputs generated from the approved tree for the trusted property.
  assert.deepEqual(result.behaviorEvidence.observations.map(o=>o.procedure),[...Array(2).fill("app.py"),...Array(8).fill("property:app.py")]);
  assert.equal(result.behaviorEvidence.tree,result.approval.tree);
  wrong=true;
  const bad=await run("unrelated");
  console.log("irrelevant assertion and wrong behavior approved",!!bad.approval);
  assert.equal(bad.approval,undefined);
  assert.equal(bad.outcome,"unapproved");
  assert.match(bad.failureReason,/failed operator behavior/);
  console.log("PASS full pipeline, original-base controls, exact delivery reconstruction, missing evidence and unrelated success denied");
}finally{rmSync(dir,{recursive:true,force:true});}
