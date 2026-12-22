---
"@runfusion/fusion": patch
---

summary: The operator behavioral check now runs Python projects that import installed dependencies instead of abstaining.
category: fix
dev: `fn run` builds a controller-owned venv per observed revision with the install command, mounted read-only for base and candidate launches; the trusted reference keeps system Python.
