---
"@runfusion/fusion": patch
---

summary: `fn run` reduces duplicate large tool outputs when the original remains in the same model context.
category: performance
dev: Byte-identical tool responses >= 2048 bytes are replaced only after an earlier full response is present; tool-call IDs, all system/user/model messages and the stored history remain unchanged. No model response or verification result is cached.
