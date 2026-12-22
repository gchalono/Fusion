import { describe, expect, it } from "vitest";
import { dedupeRepeatedToolOutputs } from "../context-dedupe.js";
const large = "synthetic source context\n".repeat(300);

describe("lossless duplicate tool-context references (offline)", () => {
  it("reuses only an earlier identical large tool result still in the same request", () => {
    const messages = [
      { role: "system", content: large },
      { role: "user", content: large },
      { role: "assistant", content: large },
      { role: "tool", tool_call_id: "a", content: large },
      { role: "tool", tool_call_id: "b", content: large },
      { role: "tool", tool_call_id: "c", content: large + "modified" },
    ];
    const before = JSON.stringify(messages);
    const result = dedupeRepeatedToolOutputs(messages);
    expect(result.replaced).toBe(1);
    expect(result.messages[3]).toEqual(messages[3]);
    expect(result.messages[4]).toMatchObject({ role: "tool", tool_call_id: "b" });
    expect(result.messages[4].content).toContain("index 3");
    expect(result.messages[5]).toEqual(messages[5]);
    expect(result.optimizedBytes).toBeLessThan(result.originalBytes);
    expect(JSON.stringify(messages)).toBe(before);
  });
  it("cannot refer to content removed by a compaction or a fresh session", () => {
    const compressed = [{ role: "system", content: "summary" }, { role: "tool", content: large }];
    expect(dedupeRepeatedToolOutputs(compressed).replaced).toBe(0);
    expect(dedupeRepeatedToolOutputs(compressed).messages).toEqual(compressed);
  });
  it("never touches short output, system instructions, user input or assistant reasoning", () => {
    const messages = [
      { role: "tool", content: "ok" }, { role: "tool", content: "ok" },
      { role: "system", content: large }, { role: "system", content: large },
      { role: "user", content: large }, { role: "user", content: large },
      { role: "assistant", content: large }, { role: "assistant", content: large },
    ];
    expect(dedupeRepeatedToolOutputs(messages).replaced).toBe(0);
  });
  it("rejects invalid thresholds rather than silently discarding content", () => {
    expect(() => dedupeRepeatedToolOutputs([], 0)).toThrow(/invalid/);
    expect(() => dedupeRepeatedToolOutputs([], Number.NaN)).toThrow(/invalid/);
  });
});
