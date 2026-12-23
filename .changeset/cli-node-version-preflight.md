---
"@runfusion/fusion": patch
---

summary: The fn command now stops with a clear message when Node.js is older than the required version.
category: fix
dev: `bin.mjs` enforces `engines.node` (read from the shipped package.json) before loading `dist/`; npm and pnpm only warn about engines.
