# Full-context repository repair

<!-- FNXC:RepositoryRepair 2026-12-18-21:52: Reduce the paid model loop to edit/test rounds, not individual file operations. -->

The new runner sends the whole small scoped repository and public tests to the
model, requests replacements for all relevant source files together, and
immediately runs the tests. If tests fail, the updated code and specific failing
test identities inform the next round. Up to three model rounds replace the
previous twelve individual tool-call requests. Passing tests export a patch
automatically; independent acceptance runs on the patched repository.

From the development checkout in Codespaces:

```sh
python3 -B evals/repository-agent/batch_live.py status
PYTHONPATH=evals/repository-agent python3 -B -m unittest -v test_batch_repair
```

The tests above are synthetic model-response controls; the last test uses real
sandbox execution and independent acceptance. They do not call the provider.

For the live support-queue fixture, the existing account operator can prepare
and launch the fresh run using the existing signer and provider key (neither is
displayed or changed). The exact model is gpt-4.1-mini-2025-04-14. Its published
standard price on December 18, 2026 is $0.40/M input and $1.60/M output;
it is deprecated, so confirm account access before signing. See the
[model documentation](https://developers.openai.com/api/docs/models/gpt-4.1-mini)
and [deprecation schedule](https://developers.openai.com/api/docs/deprecations).
The internal reservation is at most $0.078951 over three requests, not a
provider-enforced billing cap. The old signed authorities and exposure records
are not reused or overwritten. This is a new signed source binding, not a
rewrite or passing result for the historical Phase 2N manifest.

```sh
python3 -B evals/repository-agent/batch_live.py prepare
python3 -B evals/repository-agent/batch_live.py preflight
python3 -B evals/repository-agent/batch_live.py launch
```

On success the patch is at
`$HOME/fusion-repository-batch-authority-v2/run/review/candidate.patch`.
The sanitized outcome includes round count and independent grade; the raw
requests and responses remain private. This is a live MVP for the original
small Python fixture, not yet a general large-repository coding product.

If the operator key is encrypted, enter its passphrase directly in the terminal
when OpenSSL prompts (up to three minutes). Never put a passphrase into a chat,
shell command, log, or repository. An interrupted signing prompt leaves the
unsigned fixture and cases intact; repeating prepare is permitted only if the
directory contains exactly those untouched unsigned inputs. A signed or
claimed authority is never overwritten.
