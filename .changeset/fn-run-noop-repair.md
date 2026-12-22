---
"@runfusion/fusion": patch
---

summary: `fn run` avoids another repair-model call after repeated identical test failures on unchanged code.
category: performance
dev: Two fresh controller verifications must show an identical assertion failure, command, exit status and binary patch; any timeout, missing test, infrastructure error, conflict or change defers to existing repair policy. No result caching or approval reuse.
