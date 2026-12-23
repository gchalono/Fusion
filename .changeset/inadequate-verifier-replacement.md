---
"@runfusion/fusion": patch
---

summary: `fn run` names a planner-chosen verifier that proves nothing and replaces it instead of looping repairs into a stall.
category: fix
dev: A non-operator verifier that exits 0 without recognizable test or static-analysis evidence is replaced by the detected verify command or one planner correction turn (at most `MAX_VERIFIER_REPLACEMENTS` = 2), then the run fails non-resumably asking for `--verify`. The evidence standard (`classifyVerification`) is unchanged.
