---
"@runfusion/fusion": patch
---

summary: fn run reviews and fingerprints exactly the verified files; workspace git filters and flags can no longer alter or run.
category: security
dev: Controller reads of working trees use a private git dir (own index, no repo/global config, attributes from the base commit); base snapshots have no .git.
