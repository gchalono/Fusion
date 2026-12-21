---
"@runfusion/fusion": patch
---

summary: `fn run` now commits and pushes only the approved change, to the run branch of the repository it started from.
category: security
dev: Delivery builds the commit in a controller-owned clone (`<runDir>/delivery`) from the approved binary patch, checks the commit reproduces the approval fingerprint, pushes the explicit commit and reads the remote head back. Controller git commands disable hooks and fsmonitor; diffs pin presentation options (no textconv/external drivers).
