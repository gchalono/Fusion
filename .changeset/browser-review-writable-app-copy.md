---
"@runfusion/fusion": patch
---

summary: Browser review can now start dev servers that write caches into their project, such as Vite and Next.js.
category: fix
dev: P-09 (FA-3). browser-review starts the app from `app-exec`, a disposable writable copy of the verified `app-run` snapshot, mounted only in the app sandbox (`BrowserSandboxOptions.appWritable`). `app-run` is never mounted and remains the reference for the post-round integrity comparison.
