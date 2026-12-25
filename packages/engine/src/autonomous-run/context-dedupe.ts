/** Reuse byte-identical large tool results within one outgoing model context.
 * The full first occurrence MUST remain in the same outgoing message array.
 * Does not change stored history, system/user instructions, model text, or tool results.
 */
export interface HistoryMessage {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: unknown;
}
export interface DeduplicatedHistory<T extends HistoryMessage> {
  messages: T[];
  replaced: number;
  originalBytes: number;
  optimizedBytes: number;
}
export function dedupeRepeatedToolOutputs<T extends HistoryMessage>(history: readonly T[], minBytes = 2048): DeduplicatedHistory<T> {
  if (!Number.isSafeInteger(minBytes) || minBytes < 1) throw new Error("invalid minimum size");
  const seen = new Map<string, number>();
  let replaced = 0;
  let originalBytes = 0;
  let optimizedBytes = 0;
  const messages = history.map((entry, index) => {
    const content = entry.content;
    const original = typeof content === "string" ? Buffer.byteLength(content) : 0;
    originalBytes += original;
    if (entry.role !== "tool" || typeof content !== "string" || original < minBytes) {
      optimizedBytes += original;
      return entry;
    }
    const first = seen.get(content);
    if (first === undefined) {
      seen.set(content, index);
      optimizedBytes += original;
      return entry;
    }
    const reference = `[Fusion: identical full tool output is already present in tool message at index ${first}; consult that earlier response. This tool call completed; its output bytes match that earlier result.]`;
    // Do not replace when the reference would be larger than the original.
    if (Buffer.byteLength(reference) >= original) {
      optimizedBytes += original;
      return entry;
    }
    replaced++;
    optimizedBytes += Buffer.byteLength(reference);
    return { ...entry, content: reference };
  });
  return { messages, replaced, originalBytes, optimizedBytes };
}

// Operator-controlled A/B experiment. 0 disables optimization; omitted/1 enables.
// Does not change the stored transcript or the model/budget authorization path.
export function contextDeduplicationEnabled(value: string | undefined): boolean {
  return value !== "0";
}
