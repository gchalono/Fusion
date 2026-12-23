/**
 * FNXC:AutonomousRunPersistence 2026-12-23-22:55:
 * Ctrl-C or a cancelled CI job must give the run one chance to persist its candidate and state before `fn run` exits; a second signal or a stuck checkpoint exits without waiting.
 */
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installRunCancellation } from "../commands/run.js";

function source() {
  const emitter = new EventEmitter();
  return { emitter, src: { on: emitter.on.bind(emitter), off: emitter.off.bind(emitter) } as never };
}

afterEach(() => { vi.useRealTimers(); });

describe("fn run cancellation", () => {
  it("aborts the run on SIGTERM and exits 143 only after the candidate checkpoint reports", () => {
    const { emitter, src } = source();
    const exit = vi.fn();
    const c = installRunCancellation(src, exit, () => {});
    expect(c.options.signal.aborted).toBe(false);
    emitter.emit("SIGTERM", "SIGTERM");
    expect(c.options.signal.aborted).toBe(true);
    expect(c.options.signal.reason).toBe("SIGTERM");
    expect(exit).not.toHaveBeenCalled();
    c.options.onCheckpoint?.({ persisted: true });
    expect(exit).toHaveBeenCalledExactlyOnceWith(143);
    c.dispose();
  });

  it("exits 130 for SIGINT even when the checkpoint failed, and reports the failure", () => {
    const { emitter, src } = source();
    const exit = vi.fn();
    const log = vi.fn();
    const c = installRunCancellation(src, exit, log);
    emitter.emit("SIGINT", "SIGINT");
    c.options.onCheckpoint?.({ persisted: false, error: "disk full" });
    expect(exit).toHaveBeenCalledExactlyOnceWith(130);
    expect(log.mock.calls.flat().join("\n")).toContain("disk full");
    c.dispose();
  });

  it("a second signal exits immediately without waiting for the checkpoint", () => {
    const { emitter, src } = source();
    const exit = vi.fn();
    const c = installRunCancellation(src, exit, () => {});
    emitter.emit("SIGINT", "SIGINT");
    emitter.emit("SIGTERM", "SIGTERM");
    expect(exit).toHaveBeenCalledExactlyOnceWith(143);
    c.dispose();
  });

  it("exits after the grace period when the checkpoint never reports", () => {
    vi.useFakeTimers();
    const { emitter, src } = source();
    const exit = vi.fn();
    const c = installRunCancellation(src, exit, () => {}, 1_000);
    emitter.emit("SIGTERM", "SIGTERM");
    vi.advanceTimersByTime(999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exit).toHaveBeenCalledExactlyOnceWith(143);
    c.dispose();
  });

  it("ignores checkpoint reports without a signal and removes its handlers on dispose", () => {
    const { emitter, src } = source();
    const exit = vi.fn();
    const c = installRunCancellation(src, exit, () => {});
    c.options.onCheckpoint?.({ persisted: true });
    expect(exit).not.toHaveBeenCalled();
    c.dispose();
    expect(emitter.listenerCount("SIGINT")).toBe(0);
    expect(emitter.listenerCount("SIGTERM")).toBe(0);
  });
});
