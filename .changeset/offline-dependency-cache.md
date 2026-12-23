---
"@runfusion/fusion": minor
---

summary: Add `fn run --dependency-cache` so sandboxed runs install JavaScript dependencies offline from a prepared cache.
category: feature
dev: Engine `dependency-cache.ts` binds the cache read-only with offline package-manager settings; `scripts/fusion-prepare-dependency-cache.mjs` prepares and offline-verifies it. Also honors `FUSION_DEPENDENCY_CACHE`. npm and pnpm only (yarn.lock is refused); node-gyp uses the approved Node's headers via `npm_config_nodedir`; preparation never runs lifecycle scripts.
