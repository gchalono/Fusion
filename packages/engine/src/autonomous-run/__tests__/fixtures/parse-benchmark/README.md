# parse differential benchmark

Regression benchmark for Fusion's behavioral differential verifier, from Assignment 4b (`docs/live-runs/2026-12-21-assignment-4-unfamiliar-codebase/`).

- `base/parse/__init__.py`: [r1chardj0n3s/parse](https://github.com/r1chardj0n3s/parse) at `cf27a9b`, the parent of the upstream fix for catastrophic backtracking in aligned untyped fields. MIT license, see `LICENSE`.
- `candidates/upstream-7418f8d.patch`: the maintainers' fix (library file only).
- `candidates/fusion-run{1,2,3}.patch`: the library-file part of Fusion's three autonomous candidates, taken from the preserved run traces.
- `spec.json`: the differential spec. Its only permitted change is the bug itself: a non-matching input that used to time out must now return `None`.

Expected verdicts (asserted by `differential.slow.test.ts`): identical revisions pass; every candidate, including upstream, fails, each with a shrunk counterexample. Upstream fails only on the all-fill trade-off (`parse("{:<}", " ")` was `(' ',)`, now `None`), which the maintainers accepted. Adding that as a permitted change makes upstream pass while the three Fusion candidates still fail.
