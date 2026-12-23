# Frozen independent M1 acceptance

The required result IDs in `required-checks.json` are the single verdict contract shared by the CI driver and offline control verification. The black-box probe starts the delivered app from its declared `npm start` entrypoint and uses real ephemeral loopback HTTP sockets. Inputs containing account identities, notes, amounts and categories are generated only after the candidate checkout is frozen.

The probe derives its expected behavior from the unchanged public M1 `SPEC.md` (SHA-256 `61f802f838ce1a511453534fc224112d8fa0e170006611a80664145126da5d30`). It accepts rejection or stripping of undocumented fields only when rejected writes leave persisted state unchanged and accepted responses contain only canonical fields.

Offline control verification:

```sh
node .github/m1b/ledgerline/checks/independent/verify-controls.mjs
```

The controls include a separately constructed SPEC-following reference, the exact M1-A delivered tree, a previously defective control, and a deliberate fixed-summary implementation. The coding/reviewing agents work only in `gchalono/test-app`; these inputs and expected result IDs remain in the separate M1-B acceptance checkout.
