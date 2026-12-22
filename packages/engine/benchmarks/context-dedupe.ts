/** Synthetic offline transport-payload benchmark; no provider call or token inference. */
import { performance } from "node:perf_hooks";
import { dedupeRepeatedToolOutputs } from "../src/autonomous-run/context-dedupe.js";
const large = "synthetic deterministic repository output\n".repeat(512);
const messages: Array<{ role: string; content: string; tool_call_id?: string; tool_calls?: unknown }> = [
  { role: "system", content: "SYNTHETIC REQUIREMENTS" },
  { role: "user", content: "SYNTHETIC ACCEPTANCE CRITERIA" },
];
for (let i = 0; i < 16; i++) {
  messages.push({ role: "assistant", content: `tool call ${i}`,
    tool_calls: [{ id: String(i), type: "function", function: { name: "worker", arguments: '{"command":"cat synthetic.txt"}' } }] });
  messages.push({ role: "tool", tool_call_id: String(i), content: large });
}
const after = dedupeRepeatedToolOutputs(messages);
const mockCalls: number[] = [];
const mockProvider = (context: typeof messages) => {
  mockCalls.push(Buffer.byteLength(JSON.stringify(context)));
  return { role: "assistant", content: "synthetic mock response" };
};
mockProvider(messages);
mockProvider(after.messages);
const beforeBytes = Buffer.byteLength(JSON.stringify(messages));
const afterBytes = Buffer.byteLength(JSON.stringify(after.messages));
const runs = 2000;
const start = performance.now();
for (let i = 0; i < runs; i++) dedupeRepeatedToolOutputs(messages);
const overheadMs = performance.now() - start;
console.log(JSON.stringify({
  fixture: "synthetic exact repeats of the same large tool output",
  node: process.version, messages: messages.length, modelCallsBefore: 1, modelCallsAfter: 1, mockProviderCallsTotal: mockCalls.length,
  originalPromptBytes: beforeBytes, dedupedPromptBytes: afterBytes, bytesAvoided: beforeBytes - afterBytes,
  percentBytesAvoided: Number(((beforeBytes - afterBytes) / beforeBytes * 100).toFixed(2)),
  duplicateToolMessagesReplaced: after.replaced,
  benchmarkRuns: runs, aggregateTransformWallMs: Number(overheadMs.toFixed(2)),
  liveTokenSavings: null, liveCostSavingsUsd: null,
}, null, 2));
