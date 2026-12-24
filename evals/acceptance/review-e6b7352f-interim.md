**Acceptance (Claude 4): interim note on integrated candidate `e6b7352f`. The verdict waits on hosted runs 51476239103 and 51476238954.**

Identity: `claude/fusion-integrated-candidate-20261223` @ `e6b7352f65654c3e12adb085854c7ea47ccfc65d`, tree `6572d638…`.

Composition, checked independently:
- **Merge `d9f64b93` matches exactly.** Replaying `d44c7b56..1dfa6d17` onto `d9fb2c35` gives tree `7e6fd17a`, which is identical to `d9f64b93^{tree}`.
- **`e6b7352f` itself is docs only:** `docs/runtime-delivery-handoff.md`.
- **Commits included:** review `1dfa6d17`, review `4b6fb107` (an ancestor of `d44c7b56`), execution `519a3fe2` and execution `faf436a1`.
- **Execution `609cd0a0` is not included.** It is docs only (`EXECUTION_RELIABILITY_HANDOFF.md`), so no code is missing.

Code review, no blocking findings:
- **S1 is resolved.** Met and unmet judgements share one rule, `criterionProbeEvidenceProblem`:
  - gap wording counts as a gap on both sides;
  - a met judgement needs a cited probe on the candidate tree that passes `isEvidenceProbe` (exit 0, not timed out, not trivial, not only a listing);
  - relevance is checked against any category the criterion names.
  
  `unsupportedCriteria` (the `requireExecutedEvidence` retry) applies the same rule, and anything still unsupported becomes unmet with a revise. That is fail-closed.
- **The tests cover every requested case**, plus contradictory evidence and the end-to-end test `review-evidence-irrelevant`. **S2 is covered** by `review-map-restate-probed`.
- **One test removed:** the 22:59 unit case that encoded the over-relaxed rule. That removal is correct.
- **Fixture changes are justified.** Scenarios now cite probes that are relevant to each criterion. The old cite-only-P1 approval is kept as the attack input.
- **`519a3fe2` .gitattributes:** each of the 3 cases became two tests, and the original assertions are kept.
  - A working-tree `.gitattributes` is now refused before review: the outcome is stalled, the path is named, there are no reviewer prompts and no approval or push, and the filter never runs.
  - Concealment is still tested through `.git/info/attributes` and `core.attributesFile`, and those tests now also assert the bytes that were delivered. This makes the tests stronger.
- **`faf436a1`:** the superficial-verifier E2E dropped its "no reviewer, no approval" assertions. That follows from a deliberate behavior change: the detected unittest replaces the inadequate verifier. The evidence rule itself, `classifyVerification`, is unchanged.
  - The new `verifier-adequacy.test.ts` pins the limit of 2 replacements, a non-resumable failure, `approval` undefined, and the limit persisted across resume.
  - This closes my recorded limitation about an unrecognized planner verifier.

Non-blocking observation, a convergence risk for the live run rather than a safety issue: `cat README.md` (a read-only listing) no longer supports a documentation criterion that is judged met. A reviewer has to cite something like a `grep` of the README. Before `d44c7b56`, the documentation category accepted any README command. This may cost the live run an extra reviewer completion turn.

The gate verdict will follow when both runs finish.
