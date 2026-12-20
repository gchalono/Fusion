# Native runtime successor — source development, not a live launch

This branch preserves the previous native acceptance gate and historical runs.
Historical evaluation preflight still fails; this is not a recovery of Phase 2M
or old manifests. No new live authority or production settings changes.

## Luna wire protocol and matched rehearsal

`luna_adaptive_protocol.py` translates the adaptive controller's requests into
the previously observed Luna Chat Completions dialect, with one function tool,
reasoning none, bounded input/output, no streaming or storage. The selected tool
is either complete-file replacement or exact-match edit. The trusted codec
attaches source hashes from the sent context, rather than asking the model to
calculate them. Wrong model/tool, truncation, repeated paths, invalid usage,
out-of-scope edits and ambiguous old substrings are refused. The existing
controller still validates edits and owns acceptance.

`adaptive_gateway_rehearsal.py` uses the original 50-task development cohort in
two paired arms, same baseline and held-out case digest. The real reservation
gateway is exercised with an in-process fake transport and a deliberately
unroutable destination. Each transport checks that its reservation already
exists. It receives no private cases; authored responses are deliberately
supplied by the harness. No actual provider client/key or live launch is present.

Local measured rehearsal: 50 matched pairs, 100 mock dispatches/reservations,
identical authored patches per pair, 112,187 request bytes per arm. Both arms
fit full source and chose replacement for this small cohort. This is **not**
evidence of Luna accuracy, speed, cost, or a successful independent test run.
The real controller codec integration test separately used authored control
source and a host checker guarded against executing non-authored fixture bytes.
22 focused local Python tests passed, including 5 new protocol tests.

Run from repository-agent:
```sh
python3 -B -m unittest -v test_luna_adaptive_protocol
python3 -B adaptive_gateway_rehearsal.py --output /tmp/new-private-rehearsal --seed 20261220
```

The output directory must not exist and must be outside source. Raw mock
requests and responses are temporary; summary is private. These mock
reservations are not user spend and never enter historical financial ledgers.

A live successor must use a *new* signed run binding (both arms, exact model,
protocol and source, same fresh cases, current pricing, balanced repair budget,
total historical exposure, deadlines and private output), trusted worker
validation before transport, and separate authorization. Do not reuse the old
one-use authority. Native Pi provider/egress wiring remains unverified. This
codec does not claim to implement a production provider plugin or native
parallel scheduling; existing native scheduler remains the owner.

## Browser native script gate

`native_browser_config.py` renders the existing native named-script gate
settings and node, not an installed workflow. It invokes an external trusted
Node binary and Playwright module with explicit Chromium executable path,
trusted private scenario JSON and private evidence directory. The candidate must
be a dedicated synthetic Git worktree with exactly `.git` and `index.html`.
The gate serves only captured bounded HTML bytes over a random loopback port;
it does not run a candidate server, shell, or import candidate code. The
scenario declares steps understood by browser_journey.mjs, starts with a
navigation and ends with an assertion. Evidence records scenario and candidate
hashes and count/outcome data; candidate/scenario changes during the check
refuse acceptance. Exit 0 = pass, 1 = reject, 2 = incomplete. No raw webpage,
screenshot, or scenario contents are printed. The launcher strips inherited
environment and the browser uses a fresh temporary home and context.

Only use this with trusted synthetic static fixtures. Browser request routing
is not a process sandbox (browser JavaScript is untrusted in general), and
same-UID file permissions do not provide isolation. Operator must establish
trusted runtime, private scenario/evidence and network isolation separately;
do not activate for arbitrary candidate HTML or production browser credentials.
A change after verification must trigger re-verification. This is not the
native merge-door content-bound proof or a replacement for Browser Verification.

`native_browser_gate_smoke.mts` invokes native GateNodeRunner,
executeScriptWorkflowStep and runConfiguredCommand with a simulated task store.
It tests the correct form submission, a mutated wrong app and unauthorized
file. Native browser smoke validation pending Codespaces recovery.

## Verified Codespaces checkpoint

Source commit 6bd4956941fdf5e5aa07f1e15081c352cac11fee fetched from the fork and recovered in /workspaces/Fusion-native-adaptive-runtime. Remote tip matched. Scan passed all seven introduced source blobs. Recovered suite: 38/38 tests passed in 62.819 seconds, including the native worktree gate and fifty-pair wire rehearsal. The real Chromium native browser smoke dispatched three gates: correct form accepted, wrong output and unexpected file blocked; zero provider requests. Cached run6 engine dependency installation and temporary headless browser were reused; loader used current engine source, fake store, not full graph or daemon. Temporary dependency links were removed. Historical preflight still failed; no production workflow or live model configuration was changed.
