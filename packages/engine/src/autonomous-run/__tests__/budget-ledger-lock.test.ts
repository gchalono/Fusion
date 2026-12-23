/**
 * FNXC:AutonomousRunBudget 2026-12-21-11:08:
 * Fast coverage for the shared-ledger fix: guards created before each other's spend still see it at reservation time, and the ledger lock handles dead, live and unreadable holders.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetGuard, breakLockIfUnchanged, withLedgerLock } from "../budget.js";

const pricing = { inputPer1M: 10_000, cacheWritePer1M: 10_000, outputPer1M: 0 }; // $0.01 per input token
const ledgerPath = () => join(mkdtempSync(join(tmpdir(), "fusion-ledger-lock-")), "ledger.json");
const guard = (ledger: string, runId: string, maxCostUsd = 1) => new BudgetGuard({ maxCostUsd, pricing, maxOutputTokensPerCall: 1, ledgerPath: ledger, ledgerCeilingUsd: 1 }, runId);

describe("shared ceiling across guards", () => {
  it("refuses a reservation that only fits because another run's later spend was not seen", () => {
    const ledger = ledgerPath();
    const a = guard(ledger, "a");
    const b = guard(ledger, "b");
    a.reserve(60, 1); // $0.60 pending for run a
    expect(() => b.reserve(60, 1)).toThrow(/out of budget/);
    expect(b.limitUsd).toBeCloseTo(0.4, 9);
    expect(b.reserve(40, 1).usd).toBeCloseTo(0.4, 9);
  });

  it("gives back what another run settled below its reservation", () => {
    const ledger = ledgerPath();
    const a = guard(ledger, "a");
    const b = guard(ledger, "b");
    const r = a.reserve(90, 1);
    expect(() => b.reserve(20, 1)).toThrow(/out of budget/);
    a.settle({ input: 10 }, r.id); // actual $0.10
    expect(b.reserve(20, 1).usd).toBeCloseTo(0.2, 9);
  });

  it("still applies the run's own cap below the shared ceiling", () => {
    const c = guard(ledgerPath(), "c", 0.3);
    expect(() => c.reserve(31, 1)).toThrow(/out of budget/);
    expect(c.reserve(30, 1).usd).toBeCloseTo(0.3, 9);
  });
});

describe("ledger lock", () => {
  it("takes over a lock whose holder process is gone", () => {
    const ledger = ledgerPath();
    const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
    writeFileSync(`${ledger}.lock`, JSON.stringify({ pid: Number(dead.stdout), at: Date.now() }));
    expect(withLedgerLock(ledger, () => "ran")).toBe("ran");
    expect(existsSync(`${ledger}.lock`)).toBe(false);
  });

  it("refuses rather than proceeding while a live process holds the lock", () => {
    const ledger = ledgerPath();
    writeFileSync(`${ledger}.lock`, JSON.stringify({ pid: process.ppid, at: Date.now() }));
    let ran = false;
    expect(() => withLedgerLock(ledger, () => (ran = true), 30)).toThrow(/locked by process/);
    expect(ran).toBe(false);
    // A guard request under a held lock is refused as a budget stop, never sent.
    expect(existsSync(`${ledger}.lock`)).toBe(true);
  });

  it("does not take over an aged lock held by a live process", () => {
    const ledger = ledgerPath();
    const lock = `${ledger}.lock`;
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: 0, token: "live-aged-holder" }));
    const old = new Date(0);
    utimesSync(lock, old, old);
    let ran = false;
    expect(() => withLedgerLock(ledger, () => (ran = true), 0)).toThrow(/locked by process/);
    expect(ran).toBe(false);
    expect(JSON.parse(readFileSync(lock, "utf8")).token).toBe("live-aged-holder");
  });

  it("never removes a lock that another process took over while the critical section ran", () => {
    const ledger = ledgerPath();
    const successor = JSON.stringify({ pid: process.ppid, at: Date.now(), token: "successor" });
    // As if this holder were judged stale and another process took the lock over mid-section.
    withLedgerLock(ledger, () => writeFileSync(`${ledger}.lock`, successor));
    expect(readFileSync(`${ledger}.lock`, "utf8")).toBe(successor);
  });

  it("serializes stale-lock takeover so a second taker cannot remove the first taker's new lock", () => {
    const ledger = ledgerPath();
    const lock = `${ledger}.lock`;
    const stale = JSON.stringify({ pid: 2 ** 22 + 1, at: 0 });
    writeFileSync(lock, stale);
    // Another taker is mid-check (it holds the break-lock): we must not unlink anything now.
    writeFileSync(`${lock}.break`, "");
    expect(breakLockIfUnchanged(lock, stale)).toBe(false);
    expect(readFileSync(lock, "utf8")).toBe(stale);
    // Once it is done (it removed the stale lock and created its own), our stale judgement no longer matches.
    const first = JSON.stringify({ pid: process.ppid, at: Date.now(), token: "first" });
    writeFileSync(lock, first);
    rmSync(`${lock}.break`);
    expect(breakLockIfUnchanged(lock, stale)).toBe(true);
    expect(readFileSync(lock, "utf8")).toBe(first);
    expect(existsSync(`${lock}.break`)).toBe(false);
  });

  it("fails closed on an abandoned or slow break-lock until operator recovery", () => {
    const ledger = ledgerPath();
    const lock = `${ledger}.lock`;
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 1, at: 0 }));
    writeFileSync(`${lock}.break`, "");
    const old = new Date(Date.now() - 60_000);
    utimesSync(`${lock}.break`, old, old);
    expect(() => withLedgerLock(ledger, () => "ran", 30)).toThrow(/locked by process/);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(`${lock}.break`)).toBe(true);
  });

  it("never steals an aged lock from a live holder or an unknown owner", () => {
    for (const owner of [JSON.stringify({ pid: process.pid }), "", JSON.stringify({ pid: -1 })]) {
      const ledger = ledgerPath();
      const lock = `${ledger}.lock`;
      writeFileSync(lock, owner);
      const old = new Date(Date.now() - 60_000);
      utimesSync(lock, old, old);
      expect(() => withLedgerLock(ledger, () => "unsafe", 30)).toThrow(/locked by process/);
      expect(readFileSync(lock, "utf8")).toBe(owner);
    }
  });

  it("releases the lock when the critical section throws", () => {
    const ledger = ledgerPath();
    expect(() => withLedgerLock(ledger, () => { throw new Error("boom"); })).toThrow("boom");
    expect(existsSync(`${ledger}.lock`)).toBe(false);
  });
});
