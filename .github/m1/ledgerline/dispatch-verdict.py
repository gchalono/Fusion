"""FNXC:M1LiveRun 2026-12-23-02:58:
Verdict for the credential-free dispatch-boundary run (Claude-2 startup audit).
Passes only if the installed fn, with the exact live argv and the live ceiling, accepted a reservation and entered the HTTP client:
exit 97 from the preload, one captured request to chat/completions with the dummy key, the authorized model, the capped output field,
and a ledger whose only pending reservation equals the reservation the guard computes for exactly the captured bytes.
usage: dispatch-verdict.py RC CAPTURE LEDGER MODEL_ID PRICE_INPUT PRICE_CACHED PRICE_OUTPUT MAX_OUTPUT_TOKENS CEILING THINKING
FNXC:M1LiveRun 2026-12-23-07:12: operator performance-first directive: the captured request must carry reasoning_effort equal to the live THINKING level (absent only for "off"), so a dropped --thinking cannot reach the paid run unnoticed.
"""
import json, pathlib, sys

def fail(msg):
    sys.exit(f"dispatch boundary NOT reached: {msg}")

rc, cap, led, model, pin, pcached, pout, maxout, ceiling, thinking = sys.argv[1:11]
if rc != "97":
    fail(f"fn exited {rc} (97 means the preload captured the first provider request)")
if not pathlib.Path(cap).is_file():
    fail("no provider request was captured")
c = json.loads(pathlib.Path(cap).read_text())
if c["url"] != "https://api.openai.com/v1/chat/completions" or c["method"] != "POST" or c["redirect"] != "error":
    fail(f"unexpected request {c['method']} {c['url']} redirect={c['redirect']}")
if not c["authorizationMatchesDummyKey"]:
    fail("Authorization header is not the dummy key")
b = c["body"]
if not isinstance(b, dict) or b.get("model") != model or b.get("stream") is not False:
    fail("request body model/stream differ from the authorized model")
if b.get("max_completion_tokens") != int(maxout):
    fail(f"max_completion_tokens {b.get('max_completion_tokens')} != {maxout}")
expected_effort = None if thinking == "off" else thinking
if b.get("reasoning_effort") != expected_effort:
    fail(f"reasoning_effort {b.get('reasoning_effort')!r} != {expected_effort!r} (THINKING={thinking})")
if not pathlib.Path(led).is_file():
    fail("ledger was not initialized")
ledger = json.loads(pathlib.Path(led).read_text())
runs = ledger.get("runs") or {}
if len(runs) != 1:
    fail(f"ledger must hold exactly this run, found {len(runs)}")
(entry,) = runs.values()
# Reservation (budget.ts reserveLocked): bytes at the highest input rate (cache write defaults to 1.25x input) plus capped output.
rate_in = max(float(pin), float(pcached), float(pin) * 1.25)
expected = (c["bodyBytes"] * rate_in + int(maxout) * float(pout)) / 1_000_000
if entry.get("committedUsd") != 0:
    fail(f"committedUsd {entry.get('committedUsd')} != 0")
if abs(entry.get("pendingUsd", -1) - expected) > 1e-9:
    fail(f"pendingUsd {entry.get('pendingUsd')} != reservation for the captured bytes {expected}")
if expected > float(ceiling):
    fail("reservation above ceiling should have been refused")
print(f"dispatch boundary reached: reasoning_effort={b.get('reasoning_effort')}, max_completion_tokens={b.get('max_completion_tokens')}; reserved ${expected:.6f} of ${ceiling} for {c['bodyBytes']} request bytes; request entered the HTTP client with the dummy key and was not sent")
