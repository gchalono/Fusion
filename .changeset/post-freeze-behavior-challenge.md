---
"@runfusion/fusion": patch
---

summary: Behavioral approval draws a private post-freeze challenge per candidate tree and replays earlier failures.
category: security
dev: behavior-challenge.ts store under <runs-root>/.behavior-challenges; observeBehavior requires the challenge; controls and reference are validated before candidates.
