/*
FNXC:M1LiveRun 2026-12-23-03:01:
Operator directive: demonstrate successful verdict classification on realistic engine-generated state and delivery evidence before requesting approval.
The candidate's offline e2e `happy` scenario keeps its operator source scope in memory (calcScope over the seed), so this rebuilds that scope from the run's own base commit, base files and operator task
and refuses unless sha256(canonicalJson(scope)) equals the run's recorded scopeDigest: the scope handed to m1-verdict.py is then the exact one the engine enforced, not a reconstruction.
Usage (from packages/engine of the candidate): tsx e2e-scope.mts <state.json> <remote.git> <out-scope.json>
*/
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
const engine = resolve("src/autonomous-run");
const { calcScope } = await import(join(engine, "__tests__/fixtures/scenario-kit.ts"));
const { canonicalJson, sha256 } = await import(join(engine, "provenance.ts"));
const [statePath, remote, out] = process.argv.slice(2);
if (!statePath || !remote || !out) throw new Error("usage: tsx e2e-scope.mts <state.json> <remote.git> <out-scope.json>");
const state = JSON.parse(readFileSync(statePath, "utf8"));
const base: string = state.workspace?.baseCommit;
if (!/^[0-9a-f]{40}$/.test(base ?? "")) throw new Error("run state has no base commit");
const files = execFileSync("git", ["-C", remote, "ls-tree", "-r", "--name-only", base], { encoding: "utf8" }).split("\n").filter(Boolean);
const scope = calcScope(base, files, state.operatorTask ?? state.task);
const digest = sha256(canonicalJson(scope));
if (digest !== state.scopeDigest) throw new Error(`rebuilt scope digest ${digest} is not the run's enforced scopeDigest ${state.scopeDigest}`);
writeFileSync(out, JSON.stringify(scope, null, 2) + "\n");
console.log(`e2e scope: ${scope.checks.length} operator check(s), digest ${digest} equals the run's scopeDigest`);
