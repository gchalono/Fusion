# Security model and limitations

**Experimental research preview. Not a production service.**

## What the engine enforces

- **Commands in the OS sandbox.** Model-chosen commands, tests and finding reproductions run in a Linux OS sandbox (bubblewrap or unshare) with only loopback networking. Per-command and per-run cgroup limits cap memory, PIDs and CPU. The run refuses to start if the sandbox or cgroup self-test fails.
- **No credentials for child processes.** They run with credential-named variables blanked, a scratch home directory, and proxies pointed at an egress filter that refuses provider hosts. The filter is defence in depth, not a sandbox.
- **Credential scan before publishing.** Before every push and PR, the controller scans every blob of every outgoing commit, plus the commit messages and identities and the PR title and body.
  - It looks for the values of configured credential variables and common token formats.
  - A hit stops publication, and the diagnostic names only the variable.
  - It covers the outgoing commits, not pre-existing repository history.
- **Spending ceilings.** Paid runs need an explicit ceiling and explicit prices for every model used. Each request reserves its worst-case cost before it is sent. These are engine-side reservations at operator-supplied prices, **not** a provider billing cap.
- **Bounded delivery.**
  - Pushes are never forced.
  - Delivery targets the operator-specified repository and base.
  - Unverified work is published only as a draft PR.
  - Nothing is ever merged.

## What it does not guarantee

- Model review is fallible and is not adversarially tamper-proof. Approval is not a correctness or security guarantee.
- The sandbox depends on the host kernel and configuration. Run on a disposable, low-privilege machine with narrowly scoped tokens: for example, a fine-grained GitHub token limited to the one target repository.
- This snapshot passed a pattern-based secret scan before export. That is not a full secret, vulnerability or licence audit.

## Reporting

Use GitHub private vulnerability reporting, if it is enabled, or contact the maintainer privately through their GitHub profile. Do not post credentials or exploitation details publicly. Rotate any exposed credential promptly.
