# Third-party notices

Fusion is MIT-licensed. Parts of it are adapted from the projects below under their own licenses.

| Fusion file | Adapted from | License | What was adapted |
|---|---|---|---|
| `packages/engine/src/autonomous-run/repomap.ts` | [Aider](https://github.com/Aider-AI/aider) `aider/repomap.py`, `aider/special.py` (commit 5dc9490), Copyright Paul Gauthier and contributors | Apache License 2.0 ([copy](licenses/aider-LICENSE.txt)) | Symbol-reference graph weighting, personalized PageRank ranking, rank distribution to definitions, token-budget binary search and important-file list, translated to TypeScript and modified (see the file header) |

Patterns that were followed without copying code are attributed in the relevant source comments, for example LangGraph's interrupt/resume (MIT), OpenHands' browser discovery (MIT) and CrossHair's exception comparison (MIT). Runtime dependencies such as agent-browser (Apache-2.0) and Hypothesis (MPL-2.0) are used unmodified under their own licenses.
