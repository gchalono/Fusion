import { src } from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const { createRoleAgent }=await import(new URL("agents.ts",src));
const { BudgetGuard }=await import(new URL("budget.ts",src));
const cwd=mkdtempSync(join(tmpdir(),"fn-roles-"));
const model={provider:"openai",modelId:"fixture"};
const budget=new BudgetGuard({maxCostUsd:10,pricing:{inputPer1M:1,outputPer1M:2},maxOutputTokensPerCall:100,authorizedModel:"openai/fixture"},"test");
let count=0, summary=0, fail=false;
process.env.OPENAI_API_KEY="synthetic";
globalThis.fetch=async (url,init)=>{
  assert.equal(++count,budget.snapshot().reservations);
  assert(budget.snapshot().pendingUsd>0);
  const {messages,tools}=JSON.parse(init.body);
  const last=messages.at(-1);
  let message={role:"assistant",content:"finished"};
  if(!tools)summary++;
  else if(last.role==="user" && !fail)message={role:"assistant",content:null,tool_calls:[{type:"function",id:"tool",function:{name:"worker",arguments:JSON.stringify({command:"test -z \"$OPENAI_API_KEY\" && echo yes > marker"})}}]};
  else if(!fail)assert.equal(JSON.parse(last.content).exit===0,messages[0].content.startsWith("coder"));
  return Response.json({model:"fixture",usage:{prompt_tokens:20,completion_tokens:1},choices:[{finish_reason:fail?"length":message.tool_calls?"tool_calls":"stop",message}]});
};
try {
  for (const role of ["planner","coder","reviewer"]) {
    const opts={role,model,budget,cwd,systemPrompt:role,turnTimeoutMs:15000,maxToolCallsPerTurn:2};
    const agent=await createRoleAgent(opts);
    const result=await agent.prompt("initial");
    assert.equal(result.stopReason,"stop",result.error);
    assert.equal(existsSync(join(cwd,"marker")),role==="coder");
    rmSync(join(cwd,"marker"),{force:true});
    assert.equal((await agent.prompt("x".repeat(130000))).stopReason,"stop");
    assert.equal((await agent.prompt("next")).stopReason,"stop");
    assert.equal(agent.compactions(),1);
    assert.equal(existsSync(join(cwd,"marker")),role==="coder");
    rmSync(join(cwd,"marker"),{force:true});
    fail=true;
    const partial=await agent.prompt("fail");
    assert.equal(partial.text,"");
    assert.equal(partial.stopReason,"error");
    const before=count;
    assert.equal((await agent.prompt("must not retry")).stopReason,"error");
    assert.equal(count,before);
    fail=false;
    await agent.dispose();
  }
  assert.equal(summary,3);
  assert.equal(count,budget.snapshot().settled);
  console.log("PASS planner and static reviewer read-only, coder writable, no controller API key, compaction and incomplete responses", {count,summary});
} finally {rmSync(cwd,{recursive:true,force:true});}
