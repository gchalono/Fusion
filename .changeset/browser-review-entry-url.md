---
"@runfusion/fusion": patch
---

summary: Browser review now accepts origin-only app URLs and same-origin startup redirects, and explains client-side route changes.
category: fix
dev: P-09. `parseFrontendSpec` appends "/" to an origin-only URL; the app relay follows up to 5 same-origin 3xx at startup (cross-origin or loop fails fast naming the target), the controller checks the reported URL stays in the authorized origin, and the browser relay re-probes it with redirects refused. The exact smoke identity check is unchanged; `BrowserSmoke.identityNote` only diagnoses a failure.
