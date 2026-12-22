---
"@runfusion/fusion": minor
---

summary: `fn run` gives its planner and coder a ranked map of the code most relevant to the task (`--no-repo-map` turns it off).
category: feature
dev: TypeScript port of Aider's repomap ranking (Apache-2.0) with TypeScript-compiler and Python-ast tags; `--repo-map-tokens` sets the budget; map in `repo-map.txt`, cost in report.md.
