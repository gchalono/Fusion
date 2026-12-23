---
"@runfusion/fusion": patch
---

summary: Project setup now says Git is required, and how to install it, when Git is missing or cannot be run.
category: fix
dev: `GitRepositoryInitializationError.causeMessage` maps a spawn-level ENOENT/EACCES of the git binary to a named prerequisite.
