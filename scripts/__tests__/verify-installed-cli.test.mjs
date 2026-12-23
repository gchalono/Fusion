import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkArchiveEntries, extractBuildStamps, npmCacheDigest, stampProblems } from "../verify-installed-cli.mjs";

/*
FNXC:ReleaseInstall 2026-12-22-09:10:
The installed-CLI verifier must reject a fast-mode archive, a missing or duplicated build stamp, a dirty build and a build from another commit.
*/
const HEAD = "a".repeat(40);
const bundled = (stamp) => `const ENGINE_BUILD_STAMP_TEXT = ${JSON.stringify(JSON.stringify(stamp))};\n`;
const clean = { engineSourceFile: "/b/provenance.ts", engineCommit: HEAD, engineDirty: false, builtAt: "2026-12-22T00:00:00Z" };

test("release-shaped archives need the desktop runtime and SDK declarations", () => {
  const full = ["package/package.json", "package/bin.mjs", "package/dist/bin.js", "package/dist/plugin-sdk/index.d.ts", "package/dist/desktop/main.js"];
  assert.deepEqual(checkArchiveEntries(full), { missing: [], fullPackage: true });
  assert.deepEqual(checkArchiveEntries(full.slice(0, 3)), { missing: ["package/dist/plugin-sdk/index.d.ts"], fullPackage: false });
});

const esbuildStyle = (stamp) => `var ENGINE_BUILD_STAMP_TEXT = '${JSON.stringify(stamp).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}';\n`;

test("extracts the single-quoted literal esbuild emits, including escaped characters", () => {
  const tricky = { ...clean, engineSourceFile: "C:\\b\\o'k\\provenance.ts" };
  assert.deepEqual(extractBuildStamps([esbuildStyle(tricky)]), [tricky]);
  assert.deepEqual(extractBuildStamps([esbuildStyle(clean), bundled(clean)]), [clean]);
});

test("extracts one de-duplicated stamp from bundled chunks", () => {
  const stamps = extractBuildStamps([bundled(clean), `x;${bundled(clean)}`, "no stamp here", 'const ENGINE_BUILD_STAMP_TEXT = "__FUSION_ENGINE_BUILD_STAMP__";']);
  assert.deepEqual(stamps, [clean]);
  assert.deepEqual(stampProblems(stamps, HEAD), []);
});

test("rejects missing, conflicting, dirty and wrong-commit stamps", () => {
  assert.match(stampProblems([], HEAD)[0], /no engine build stamp/);
  assert.match(stampProblems(extractBuildStamps([bundled(clean), bundled({ ...clean, builtAt: "later" })]), HEAD)[0], /2 different/);
  assert.match(stampProblems([{ ...clean, engineDirty: true }], HEAD)[0], /engineDirty is true/);
  assert.match(stampProblems([{ ...clean, engineCommit: "b".repeat(40) }], HEAD)[0], /is not the expected/);
  assert.match(stampProblems([{ ...clean, engineDirty: undefined }], HEAD)[0], /engineDirty is undefined/);
});

test("npm cache content digest is stable across npm's index rewrites and log files, and tracks content", () => {
  const cache = mkdtempSync(join(tmpdir(), "verify-npm-cache-"));
  mkdirSync(join(cache, "_cacache", "content-v2"), { recursive: true });
  writeFileSync(join(cache, "_cacache", "content-v2", "a"), "dep");
  const first = npmCacheDigest(cache);
  mkdirSync(join(cache, "_logs"));
  writeFileSync(join(cache, "_logs", "debug.log"), "noise");
  writeFileSync(join(cache, "_update-notifier-last-checked"), "");
  assert.deepEqual(npmCacheDigest(cache), first);
  mkdirSync(join(cache, "_cacache", "index-v5"));
  writeFileSync(join(cache, "_cacache", "index-v5", "bucket"), "rewritten by npm");
  const reindexed = npmCacheDigest(cache);
  assert.notEqual(reindexed.sha256, first.sha256);
  assert.equal(reindexed.contentSha256, first.contentSha256);
  writeFileSync(join(cache, "_cacache", "content-v2", "a"), "changed");
  assert.notEqual(npmCacheDigest(cache).contentSha256, first.contentSha256);
  assert.equal(first.contentFiles, 1);
});
