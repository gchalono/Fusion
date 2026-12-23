import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, execFileSync } from "node:child_process";
import process from "node:process";
import { prepareFixtures } from "./prepare.mjs";
import { compareSuite } from "../compare.mjs";

const run = (root, task, variant) => {
  const dir = join(root, task.id);
  return spawnSync("python3", ["-m", "unittest", "discover", "-v", "-s", join(dir, "independent"), "-p", "test_*.py"], {
    encoding: "utf8", timeout: 15_000, env: { ...process.env, DX_CANDIDATE: join(dir, variant) },
  });
};

test("three independent evaluators each reject known-bad base and accept known-good solution", () => {
  const root = mkdtempSync(join(tmpdir(), "fusion-dx-fixtures-"));
  try {
    const suite = prepareFixtures(root);
    assert.equal(suite.tasks.length, 3);
    for (const task of suite.tasks) {
      const neg = run(root, task, "negative"), pos = run(root, task, "positive");
      assert.equal(neg.status, 1, task.id + " negative control must fail: " + neg.stderr);
      assert.match(neg.stderr, /Ran 3 tests/);
      assert.match(neg.stderr, /FAILED \(failures=2\)/);
      assert.doesNotMatch(neg.stderr, /ERROR:/);
      assert.equal(pos.status, 0, task.id + " positive control must pass: " + pos.stderr);
      assert.match(pos.stderr, /Ran 3 tests/);
      assert.match(pos.stderr, /\bOK\b/);
      const actual = execFileSync("git", ["-C", join(root, task.id, "negative"), "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
      assert.equal(actual, task.baseCommit);
      const tracked = execFileSync("git", ["-C", join(root, task.id, "negative"), "ls-files"], { encoding: "utf8" });
      assert.doesNotMatch(tracked, /test_acceptance/);
      assert.equal(existsSync(join(root, task.id, "positive", ".git")), false);
    }
    const checked = compareSuite(suite, []);
    assert.equal(checked.complete, false);
    assert.equal(checked.missing.length, 9); // 3 tasks by 3 tools, never fabricated
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("fixture baseline commits are stable across clean generation", () => {
  const a = mkdtempSync(join(tmpdir(), "fusion-dx-a-"));
  const b = mkdtempSync(join(tmpdir(), "fusion-dx-b-"));
  try {
    const first = prepareFixtures(a), second = prepareFixtures(b);
    assert.deepEqual(first.tasks.map((task) => task.baseCommit), second.tasks.map((task) => task.baseCommit));
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});
