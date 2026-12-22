---
"@runfusion/fusion": patch
---

summary: The dashboard's cloudflared installer now downloads into a private temporary folder instead of a shared /tmp path.
category: security
dev: installCloudflared uses mkdtemp (0700) and removes it afterwards; other local users can no longer pre-create or swap /tmp/cloudflared between the checksum and install.
