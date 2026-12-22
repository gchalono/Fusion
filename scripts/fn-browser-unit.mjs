// FNXC:AutonomousRunBrowserReview 2026-12-22-02:03: supplemental Node replay, not a Vitest replacement.
import "./fn-audit-loader.mjs";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
const tests = [], cleanups = [];
const it = (name, fn) => tests.push([name, fn]);
it.skipIf = condition => { assert.equal(condition, false, "this replay requires Linux"); return it; };
const expect = (actual, inverse = false) => {
  const check = fn => (...args) => inverse ? assert.throws(() => fn(...args), assert.AssertionError) : fn(...args);
  return {
    get not() { return expect(actual, !inverse); },
    toBe: check(wanted => assert.equal(actual, wanted)),
    toEqual: check(wanted => assert.deepEqual(actual, wanted)),
    toMatchObject: check(wanted => assert.partialDeepStrictEqual(actual, wanted)),
    toBeDefined: check(() => assert.notEqual(actual, undefined)),
    toBeUndefined: check(() => assert.equal(actual, undefined)),
    toContain: check(wanted => assert(actual.includes(wanted))),
    toHaveLength: check(wanted => assert.equal(actual.length, wanted)),
    toMatch: check(pattern => assert.match(actual, pattern)),
    toBeLessThan: check(wanted => assert(actual < wanted)),
    toBeLessThanOrEqual: check(wanted => assert(actual <= wanted)),
  };
};
globalThis[Symbol.for("fusion.browser.unit")] = { it, describe: (_name, fn) => fn(), expect, afterAll: fn => cleanups.push(fn) };
registerHooks({ resolve(name, context, next) {
  if (name === "vitest") return { shortCircuit: true,
    url: 'data:text/javascript,export const {it,describe,expect,afterAll}=globalThis[Symbol.for("fusion.browser.unit")]' };
  return next(name, context);
}});
await import("../packages/engine/src/autonomous-run/__tests__/browser.test.ts");
let failures = 0;
try {
  for (const [name, fn] of tests) {
    try { await fn(); console.log("PASS", name); }
    catch (error) { failures++; console.log("FAIL", name, error.stack); }
  }
} finally {
  for (const cleanup of cleanups) await cleanup();
}
console.log(JSON.stringify({ runner: "Node source replay, not Vitest", cases: tests.length, failures }));
process.exitCode = failures ? 1 : 0;
