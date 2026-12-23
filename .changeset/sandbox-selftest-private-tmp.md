---
"@runfusion/fusion": patch
---

summary: Fix the worker sandbox check wrongly rejecting working isolation when the temp directory is under /tmp.
category: fix
dev: sandboxSelfTest now reads host content before writing and compares bytes; a sandbox-local file in the private /tmp is no longer counted as a leak.
