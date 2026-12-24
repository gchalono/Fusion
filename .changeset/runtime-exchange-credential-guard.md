---
"@runfusion/fusion": patch
---

summary: Exchange recordings now refuse every credential in the run environment, not only the provider key.
category: security
dev: `credentialValues()` collects credential-named env values (`*_TOKEN`, `*API_KEY*`, `*SECRET*`, `*PASSWORD*`); the recorder checks raw and JSON-escaped forms.
