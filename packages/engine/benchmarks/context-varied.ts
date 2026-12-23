/** Offline varied-context A/B benchmark: byte counts and rough estimates only.
 * No provider calls; success, failure, repair and abstention labels are fixed
 * synthetic scenarios, NOT outcomes decided by an evaluator.
 */
import { performance } from "node:perf_hooks";
import { contextDeduplicationEnabled, dedupeRepeatedToolOutputs } from "../src/autonomous-run/context-dedupe.js";

type Message = { role: string; content: string | null; tool_call_id?: string; tool_calls?: unknown };
const sys: Message = { role: "system", content: "Requirements: keep tests passing; never invent evidence." };
const user: Message = { role: "user", content: "Implement safe parser with documented error handling." };
const call = (id: string, command: string): Message => ({ role: "assistant", content: null,
  tool_calls: [{ id, type: "function", function: { name: "worker", arguments: JSON.stringify({ command }) } }] });
const out = (id: string, content: string): Message => ({ role: "tool", tool_call_id: id, content });
const huge = (tail: string) => "test/example.test.ts\n".repeat(128) + tail;
const cases: Array<{ name: string; outcome: string; history: Message[]; modelCalls: number }> = [
  { name: "successful_small_tools", outcome: "accepted", modelCalls: 2,
    history: [sys,user,call("a","git status"),out("a","clean"),call("b","npm test"),out("b","3 tests passed")] },
  { name: "failed_same_tests", outcome: "rejected", modelCalls: 3,
    history: [sys,user,call("a","npm test"),out("a",huge("AssertionError: Expected 4 got 5")),
      call("b","npm test"),out("b",huge("AssertionError: Expected 4 got 5")),
      call("c","npm test"),out("c",huge("AssertionError: Expected 4 got 5"))] },
  { name: "repair_evolving_diagnostics", outcome: "stalled", modelCalls: 3,
    history: [sys,user,call("a","npm test"),out("a",huge("Expected 4 got 8")),
      call("b","npm test"),out("b",huge("Expected 4 got 6")),
      call("c","npm test"),out("c",huge("Expected 4 got 5"))] },
  { name: "infrastructure_abstention", outcome: "abstention", modelCalls: 1,
    history: [sys,user,call("a","npm test"),out("a","ENOENT: missing dependency"),call("b","npm test"),out("b","EAI_AGAIN: registry blocked")] },
  { name: "compacted_resume", outcome: "in_progress", modelCalls: 1,
    history: [sys,user,{role:"assistant",content:"Compaction summary: latest checks unresolved."},call("a","npm test"),out("a",huge("stable, only first tool output after restart"))] },
];
const results = cases.map(({name,outcome,history,modelCalls}) => {
  const baseline = contextDeduplicationEnabled("0") ? dedupeRepeatedToolOutputs(history).messages : history;
  const optimized = contextDeduplicationEnabled("1") ? dedupeRepeatedToolOutputs(history) : {messages:history,replaced:0};
  const before = Buffer.byteLength(JSON.stringify(baseline));
  const after = Buffer.byteLength(JSON.stringify(optimized.messages));
  if (after > before || optimized.messages.length !== history.length) throw new Error("history mutation or regression");
  return {
    name,outcomeBefore:outcome,outcomeAfter:outcome,
    modelCallsBefore:modelCalls,modelCallsAfter:modelCalls,
    promptBytesBefore:before,promptBytesAfter:after,replaced:optimized.replaced,
    estimatedTokensBefore:Math.ceil(before / 4),estimatedTokensAfter:Math.ceil(after / 4),
    actualProviderTokensBefore:null,actualProviderTokensAfter:null,liveCostSavingsUsd:null,
  };
});
const started=performance.now();
for(let i=0;i<1000;i++)for(const item of cases) dedupeRepeatedToolOutputs(item.history);
console.log(JSON.stringify({kind:"synthetic_varied_transcripts",node:process.version,
  tokenEstimator:"ceil(UTF8 JSON bytes / 4): rough proxy, not tokenizer or usage",
  results,transformLoops:1000,transformOverheadMs:+(performance.now()-started).toFixed(2),
  interpretation:"No observed provider calls, no live token measurements, acceptance outcomes fixed by scenario."},null,2));
