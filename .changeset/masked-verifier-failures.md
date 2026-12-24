---
"@runfusion/fusion": patch
---

summary: Verification no longer passes when a piped or `|| true` test command hides failures the test runner reported.
category: fix
dev: classifyVerification also refuses unittest `FAILED (...)`, pytest `N error(s) in`, go `--- FAIL:`/`FAIL<TAB>pkg` and rspec `N failure(s)` summaries on a zero exit, and recognises rspec's passing summary.
