---
"@runfusion/fusion": patch
---

summary: Each run's sandboxed commands share one aggregate resource cap, and at most four runs hold worker capacity per host.
category: security
dev: worker-limits.ts admitRun/withRunScope/bindRunGroup; RUN_LIMITS 3 GiB/512 pids/4 CPUs; MAX_CONCURRENT_RUNS 4; dead-owner run groups reclaimed.
