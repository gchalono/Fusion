---
"@runfusion/fusion": minor
---

summary: `fn run` accepts a source scope without behavioral checks; such spec-only runs are reported as not independently verified.
category: feature
dev: An absent or empty `checks` list is spec-only (operatorChecks in behavior-evidence.ts); approval evidence records `oracle: "none"`; supplied checks are validated as before.
