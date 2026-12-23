#!/usr/bin/env node

import { constants } from "node:fs";
import { readFileSync } from "node:fs";
import { access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = dirname(fileURLToPath(import.meta.url));
const distEntry = resolve(packageDir, "dist", "bin.js");
const skillsGetEntry = resolve(packageDir, "dist", "skills-get-bin.js");

function isSkillsGetInvocation(argv) {
  const cleanedArgs = [];
  let hasProjectFlag = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    // Global terminal flags and invalid global flag forms retain full CLI parsing.
    if (arg === "--version" || arg === "-v" || arg === "--help" || arg === "-h") return false;
    if (arg === "--quiet" || arg === "-q" || arg === "--skip-onboarding") continue;
    if (arg === "--project" || arg === "-P") {
      const projectName = argv[index + 1];
      if (hasProjectFlag || !projectName || projectName.startsWith("-")) return false;
      hasProjectFlag = true;
      index += 1;
      continue;
    }
    cleanedArgs.push(arg);
  }
  return cleanedArgs[0] === "skills" && cleanedArgs[1] === "get";
}

/*
 * FNXC:InstallPreflight 2026-12-23-00:23:
 * An independent operator must get an explicit diagnostic for a missing prerequisite instead of a cryptic failure deep inside the bundle.
 * npm and pnpm only warn about `engines`, so the launcher enforces the declared `engines.node` minimum itself, before any bundled code loads.
 * The range is read from the shipped package.json so the check cannot drift from the declaration; an unrecognised range shape is not enforced.
 */
function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? match.slice(1, 4).map(Number) : null;
}

function isBelow(current, minimum) {
  for (let index = 0; index < 3; index += 1) {
    if (current[index] !== minimum[index]) return current[index] < minimum[index];
  }
  return false;
}

function enforceNodeEngine() {
  let range;
  try {
    range = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8"))?.engines?.node;
  } catch {
    return;
  }
  const minimumText = typeof range === "string" ? /^>=\s*(\d+\.\d+\.\d+)\s*$/.exec(range)?.[1] : undefined;
  const minimum = minimumText ? parseVersion(minimumText) : null;
  const current = parseVersion(globalThis.process.versions.node);
  if (!minimum || !current || !isBelow(current, minimum)) return;
  globalThis.console.error(
    `Fusion requires Node.js ${range}, but this is Node.js ${globalThis.process.versions.node} (${globalThis.process.execPath}).\n` +
      `Install Node.js ${minimumText} or newer (https://nodejs.org/), make sure it is first on PATH, and re-run.`,
  );
  globalThis.process.exit(1);
}

enforceNodeEngine();

const selectedEntry = isSkillsGetInvocation(globalThis.process.argv.slice(2))
  ? skillsGetEntry
  : distEntry;

try {
  await access(selectedEntry, constants.F_OK);
} catch {
  globalThis.console.error(
    `Fusion CLI build output is missing at ${selectedEntry}. Run \`pnpm build\` before invoking this source checkout.`,
  );
  globalThis.process.exit(1);
}

/*
 * FNXC:CliAwaitLiveness 2026-08-11-09:17:
 * Retain top-level await so an unsettled CLI completion remains Node's loud,
 * non-zero diagnostic rather than a silent partial success. FN-8954 fixes the
 * awaited QMD child liveness at its source; this shim must not force exit 0,
 * which would truncate `serve`, `dashboard`, or `daemon` as well.
 */
await import(pathToFileURL(selectedEntry).href);
