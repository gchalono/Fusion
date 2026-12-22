---
"@runfusion/fusion": patch
---

summary: fn run browser review runs the app in its own sandbox, so the app can no longer tamper with browser evidence.
category: security
dev: The app sandbox and the browser sandbox are joined only by a controller forward over a unix socket; smoke checks flag navigation; screenshots come only from the broker log.
