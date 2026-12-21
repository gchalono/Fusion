import { src } from "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({resolve(s,c,n){
  if(s.endsWith("agent-session-helpers.js") || s === "./network.js" || s.endsWith("custom-providers.js")) return {shortCircuit:true,url:"data:text/javascript,export function readCustomProviders(){return []}export function createResolvedAgentSession(){throw Error()}export function ensureProxyAwareDispatcher(){}"};
  return n(s,c);
}});
const { BudgetGuard }=await import(new URL("budget.ts",src));
const { wrapSession }=await import(new URL("agents.ts",src));
const { assertSpendingPolicy }=await import(new URL("spending-policy.ts",src));
const pricing={inputPer1M:1,outputPer1M:2};
const identity="openai/m";
const options={maxCostUsd:1,pricing,maxOutputTokensPerCall:50,authorizedModel:identity};
assert.throws(()=>assertSpendingPolicy({budget:options}),/explicit/);
for(const price of [0,-1,NaN,Infinity,undefined]) assert.throws(()=>new BudgetGuard({...options,pricing:{...pricing,outputPer1M:price}},"bad"));
const g=new BudgetGuard(options,"local");
const model={provider:"openai",id:"m"};
const sent=[];
const agent={async streamFunction(m,ctx,opts){
  const payload=await opts.onPayload(ctx,m);
  sent.push(JSON.stringify(payload));
  return {result:async()=>({usage:{input:1,output:1}})};
}};
wrapSession({agent,subscribe:()=>()=>{}},{role:"planner",model:{provider:"openai",modelId:"m"},budget:g});
for(const [payload,opts] of [[{model:"other"},{}],[{model:"m"},{onPayload:()=>({model:"other"})}],[{model:"m",toJSON(){return {model:"other"}}},{}],[{model:"m",provider:"elsewhere"},{}],[{},{}],[{model:"m",n:2},{}],[{model:"m",modelId:"other"},{}]]) {
  await assert.rejects(agent.streamFunction(model,payload,opts));
}
assert.equal(sent.length,0);
assert.equal(g.snapshot().reservations,0);
await (await agent.streamFunction(model,{model:"m",messages:[]},{})).result();
assert.equal(g.snapshot().settled,1);
const input={model:"m",messages:[{content:"ok"}]};
const {payload,reservationId}=g.guardRequest(input,identity);
input.messages[0].content="changed";
assert.throws(()=>{payload.messages[0].content="changed";});
const body=JSON.stringify(payload);
assert.throws(()=>g.takeDispatch(reservationId,identity,body+" "));
assert.throws(()=>g.takeDispatch(reservationId,"other/m",body));
g.takeDispatch(reservationId,identity,body);
assert.throws(()=>g.takeDispatch(reservationId,identity,body));
pricing.inputPer1M=0;
assert.throws(()=>g.guardRequest(input,identity));
assert(g.settle({input:1,output:1},reservationId,identity)>0);
console.log("PASS explicit roles, pricing, alternate hooks, serialized model, aliases, nested mutation, summary, one-use dispatch, snapshot rates");
