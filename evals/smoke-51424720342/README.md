# Preserved unapproved csvstats candidate

- Smoke run: [Fusion Actions 51424720342](https://github.com/gchalono/Fusion/actions/runs/51424720342)
- Fusion engine base: `1a535a7077d822ded1e910647322163b26af81d1`
- Generated candidate commit: `33a35ded4d1a8bcd144bcbdcd58292833c88e2d8` on `fusion/build-csvstats-a-small-python--993d`
- Reconstructed from the exact base commit `a8257eec7f306e452f62bc7308f5143e72ab4f46`; the original generated commit was not pushed, so commit-object equality is unverified. All seven patch blob prefixes match.
- Outcome: `review_escalated`; no PR/delivery was made.
- Contents: `candidate/` is the generated final candidate; `generated.patch` is the controller printed patch from the workflow evidence log.

This is diagnostic evidence, not an accepted delivery. Claude 3's existing black-box evaluator scored it **16/16**. An additional task-spec probe identifies an uncovered numeric-classification defect: scientific notation such as `1e2` is rejected despite the assignment requiring values parseable as an int or float. The README requirement was judged from unrelated multiline CLI output, and criteria 10/11 were left unassessed without actionable findings. Preserve all distinctions when evaluating the candidate.
