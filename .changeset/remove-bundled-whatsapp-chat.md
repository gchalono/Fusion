---
"@runfusion/fusion": patch
---

summary: Remove the bundled WhatsApp Chat plugin, which depended on a vulnerable library fetched without integrity pinning.
category: security
dev: Baileys 6.17.16 (deprecated for GHSA-qvv5-jq5g-4cgg) pulled libsignal and its eslint-config as codeload.github.com tarballs with no lockfile integrity. Plugin source stays in plugins/fusion-plugin-whatsapp-chat; see docs/restricted-runtime/clean-host-install.md.
