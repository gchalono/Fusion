---
"@runfusion/fusion": patch
---

summary: fn run no longer counts trivial or self-failing probes, or test runs with zero tests, as verification evidence.
category: fix
dev: New `autonomous-run/probes.ts`; reviewer probes that only set an exit status, name nothing in the repository, or fail on their own inline code stay `unverified`; trivial planner verify commands emit `verify-rejected`.
