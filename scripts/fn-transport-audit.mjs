import { src } from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
const { controllerTransport }=await import(new URL("wire-provider.ts",src));
const { BudgetGuard }=await import(new URL("budget.ts",src));
const opts={authorizedModel:"openai/m",pricing:{inputPer1M:1,outputPer1M:2},maxOutputTokensPerCall:100,maxCostUsd:1};
const model={provider:"openai",modelId:"m"};
const guard=new BudgetGuard(opts,"wire");
const sent=[];
process.env.OPENAI_API_KEY="synthetic";
let active=guard;
globalThis.fetch=async (url,init)=>{
  assert.equal(url,"https://api.openai.com/v1/chat/completions");
  assert.equal(init.redirect,"error");
  assert.equal(init.headers.Authorization,"Bearer synthetic");
  const body=JSON.parse(init.body);
  assert.equal(body.model,"m");
  assert.equal(body.max_completion_tokens,100);
  assert(active.snapshot().pendingUsd>0);
  assert.equal(active.snapshot().reservations,sent.length+1);
  sent.push(init.body);
  const mode=body.messages[0].content;
  if(mode==="failure")throw Error("socket failed");
  if(mode==="busy")return new Response("busy",{status:429});
  if(mode==="slow")await new Promise(r=>setTimeout(r,20));
  return Response.json({
    model: mode==="wrong"?"other":"m",
    usage: mode==="unknown"?undefined:{prompt_tokens:10,completion_tokens:5},
    choices:[{finish_reason:mode==="truncated"?"length":"stop",message:{role:"assistant",content:"not a plan"}}],
  });
};
const record=()=>{};
for(const bad of [{...model,provider:"cli"},{...model,modelId:"other"}])assert.throws(()=>controllerTransport(bad,guard,record));
const send=controllerTransport(model,guard,record);
const call=(s,p="turn")=>send([{role:"user",content:s}],AbortSignal.timeout(2000),p);
await Promise.all([call("slow"),call("compact","summary"),call("review")]);
assert(!JSON.parse(sent[1]).tools);
for(const kind of ["wrong","busy","failure","unknown","truncated"])await assert.rejects(call(kind));
assert.equal(sent.length,8);
await call("retry");
assert.equal(guard.snapshot().reservations,9);
assert.equal(guard.snapshot().settled,9);
assert.equal(guard.snapshot().pendingUsd,0);
assert(guard.snapshot().committedUsd>0.001);
const small=new BudgetGuard({...opts,maxCostUsd:0.000001},"exhausted");
await assert.rejects(controllerTransport(model,small,record)([],AbortSignal.timeout(1000),"summary"),/out of budget/);
await assert.rejects(send([],AbortSignal.abort(),"turn"));
assert.equal(sent.length,9);
console.log("PASS no live HTTP, provider, request, retry, concurrent summary, failure, malformed response, exhaustion, pre-abort",guard.snapshot());
