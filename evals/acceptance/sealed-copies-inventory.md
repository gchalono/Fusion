# Sealed acceptance copies on DealSpec: inventory, exposure and cleanup procedure

Owner: Claude 4, independent acceptance lane. Dated 2026-12-24 (round 6). This document is contents-free: it names branches, SHAs and classes of material only.

## Inventory (Fusion acceptance material on `gchalono/DealSpec`, a private repository)
| Branch | Tip SHA | Material class | On DealSpec since (UTC) | Archived in private acceptance repo |
|---|---|---|---|---|
| `claude/acceptance-heldout-20261224` | `e7a1b0aae7007ef79439926f98c271436c288c82` | held-out engine tests and reconstructor (commitment `ee2ba952…`) | 2026-12-24 01:58 | yes, identical SHA |
| `claude/acceptance-aq1-20261224` | `77861a2a753cffc9899505b48a3dc5361388c3ad` | aq1-v1 auditor, fixtures and AQ1-B v1 (commitment `c1a587c7…`) | 2026-12-24 09:44 | yes, identical SHA |
| `claude/acceptance-future-tasks-20261224` | `16a146250d4c694fac9a83691804e3695d781f12` | future live tasks T1/T2: specs, evaluators, controls and base bundles | 2026-12-24 09:33 | yes, identical SHA |
| `claude/csvstats-evaluator-v2` | `6444f43fda575e3bcced73ccac4ee09cfada3237` | csvstats live-run evaluators V1/V2 | 2026-12-23 20:46 | yes, identical SHA |
| `claude/csvstats-evaluator-v3` | `8b094169f6f42bab5e451a21f11c7bdd603ec6d2` | csvstats evaluators V1–V3 and V3 record | 2026-12-24 01:56 | yes, identical SHA |
| `claude/eval-sealed-practical-v1` | `34da36deaa4cd66cc4fd4d2f24c1758791fe5aaf` | csvstats evaluator V1 (earliest) | 2026-12-23 19:57 | yes, identical SHA |

The branches `claude/acceptance-phase3-frozen` and `claude/acceptance-candidate-*` are DealSpec's own product acceptance, outside Fusion's scope, and are not assessed here.

**Never placed outside the private acceptance repository:** aq2-v1 (`552fb5c1…`), aq1b-v2 (`31394b49…`) and aq1b-v3 (`5ca123eb…`).

## Exposure assessment
The DealSpec branches are separated from the implementation lanes only by convention. The lanes coordinate through DealSpec#23, so they may have repository read access, and GitHub offers no read audit for this repository. **Every item above is therefore treated as potentially exposed from the time shown.** No evidence suggests that any lane actually read them.

| Class | Risk | Consequence |
|---|---|---|
| Held-out engine tests | Medium. They are already used, but future candidates could be tuned to them. | Results on candidates up to successor-4 stand. For later candidates, weight shifts to the private-only suites, and held-out passes count as regression evidence, not unseen evidence. |
| aq1-v1 and AQ1-B v1 | Low to medium. AQ1-B v1 is a known-defective instrument. | No change. |
| csvstats evaluators | Medium. They score a model-written program, not the engine, so tuning the engine to them is indirect. | Still usable for a controlled repeat, with that caveat recorded. |
| **T1/T2 future live tasks** | **High.** They are unused, and their value depends on being unseen. | Before T1/T2 support any release claim, either the operator confirms the implementation sessions never had DealSpec branch access, or fresh replacement tasks are authored in the private repository only. |

## Recommended controlled cleanup (operator action; nothing has been deleted)
1. **Done:** each branch is archived in the private acceptance repository as `archive/dealspec/<branch>` with an identical tip SHA, so history and hashes stay verifiable.
2. The operator verifies the archives: tip SHAs equal, and the private `verify-commitments.sh` passes.
3. The operator records the exposure windows (creation time to deletion time) on DealSpec#23.
4. The operator deletes the six DealSpec branches, and any open pull requests from them. GitHub may keep unreachable commits retrievable by SHA for some time; if that matters, ask GitHub support to purge them.
5. Acceptance then refers only to the private archives, citing the same SHAs and commitments, so auditability is preserved.
