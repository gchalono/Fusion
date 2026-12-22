---
"@runfusion/fusion": patch
---

summary: fn run approval now checks each behavior on fresh inputs against an operator reference, so hardcoded answers fail.
category: security
dev: BehaviorCheck.property {reference, args, count}; inputs derive from sha256(policy, tree, criterion); checks without a property are refused.
