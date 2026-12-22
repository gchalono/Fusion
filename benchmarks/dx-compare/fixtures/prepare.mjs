#!/usr/bin/env node
/** Generate original public/synthetic coding tasks and independent evaluators.
 * This script executes git locally only; never invokes a model, remote or API.
 * Only the checked-in positive-control trees are executed by fixture tests.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import process from "node:process";
import console from "node:console";
import { fileURLToPath, pathToFileURL } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const tasks = JSON.parse(readFileSync(join(HERE, "tasks.json"), "utf8")).tasks;
function writeFiles(dir, files) {
  for (const [path, data] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data, "utf8");
  }
}
function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env: {
    ...process.env, GIT_AUTHOR_NAME: "Synthetic DX", GIT_COMMITTER_NAME: "Synthetic DX",
    GIT_AUTHOR_EMAIL: "dx@example.invalid", GIT_COMMITTER_EMAIL: "dx@example.invalid",
    GIT_AUTHOR_DATE: "2025-01-01T00:00:00+0000", GIT_COMMITTER_DATE: "2025-01-01T00:00:00+0000",
  } }).trim();
}
export function prepareFixtures(out) {
  mkdirSync(out, { recursive: true });
  const suite = { version: 1, tasks: [] };
  for (const task of tasks) {
    const folder = join(out, task.id);
    const negative = join(folder, "negative");
    const positive = join(folder, "positive");
    const evaluator = join(folder, "independent");
    if (existsSync(negative) || existsSync(positive) || existsSync(evaluator)) {
      throw new Error("fixture directory must be new: " + folder);
    }
    mkdirSync(negative, { recursive: true });
    writeFiles(negative, task.base);
    git(negative, "init", "-q", "-b", "main");
    git(negative, "add", ".");
    git(negative, "commit", "-q", "-m", "fixed benchmark starting tree");
    const baseCommit = git(negative, "rev-parse", "HEAD");
    cpSync(negative, positive, { recursive: true,
      filter: (src) => !src.split("/").includes(".git") });
    writeFiles(positive, task.positive);
    mkdirSync(evaluator, { recursive: true });
    writeFileSync(join(evaluator, "test_acceptance.py"), task.tests, "utf8");
    suite.tasks.push({
      id: task.id, repo: negative, task: task.assignment,
      baseCommit, verifyCommand: "python3 -m unittest discover -v -s " + evaluator,
      criteria: task.criteria,
    });
  }
  writeFileSync(join(out, "suite.json"), JSON.stringify(suite, null, 2) + "\n", "utf8");
  return suite;
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "fusion-dx-benchmark-"));
  const result = prepareFixtures(out);
  console.log(JSON.stringify({ root: out, tasks: result.tasks.map((x) => ({ id: x.id, baseCommit: x.baseCommit })) }, null, 2));
}
