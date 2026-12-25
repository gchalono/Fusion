#!/usr/bin/env python3
"""
FNXC:ArtifexEvidence 2026-12-25-22:45:
Offline regression tests for evidence_record.py (operator-authorized correction before the paid RC2 smoke).
They cover heterogeneous role models with separate price schedules, missing reviewer metadata (never substituted), inconsistent evidence, per-role token usage and settled cost, and long-context pricing bounds.
Synthetic inputs only: no network, no real credentials, no provider exchanges. Run: python3 -I scripts/artifex/test_evidence_record.py
"""
import importlib.util
import json
import pathlib
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("evidence_record", HERE / "evidence_record.py")
er = importlib.util.module_from_spec(spec)
spec.loader.exec_module(er)

MINI, STRONG = "openai/gpt-5.4-mini-2026-03-17", "openai/gpt-5.4-2026-03-05"
ENV_RC2 = {"MODEL": MINI, "REVIEWER_MODEL": STRONG, "PRICE_INPUT": "0.75", "PRICE_CACHED": "0.075", "PRICE_OUTPUT": "4.50",
           "LONG_CONTEXT_THRESHOLD": "272000", "PRICE_LONG_INPUT": "1.50", "PRICE_LONG_OUTPUT": "6.75",
           "REVIEWER_PRICE_INPUT": "5.00", "REVIEWER_PRICE_CACHED": "0.50", "REVIEWER_PRICE_OUTPUT": "22.50", "MAX_COST_USD": "8"}
CMD_RC2 = (f"fn run --repo gchalono/test-app --base main --base-commit {'a' * 40} --task-file /t/task.md --source-scope /t/scope.json --model {MINI} --thinking off "
           "--max-cost-usd 8 --budget-ceiling 8 --budget-ledger /t/l.json --price-input 0.75 --price-cached 0.075 --price-output 4.50 --max-output-tokens 32000 "
           "--long-context-threshold 272000 --price-long-input 1.50 --price-long-output 6.75 --no-browser-review --record-exchanges /t/ev/exchanges.json "
           f"--max-duration-minutes 40 --pr --draft --runs-dir /t/runs --json --reviewer-model {STRONG} --reviewer-price-input 5.00 --reviewer-price-output 22.50 "
           "--reviewer-price-cached 0.50 ")
COSTS = {"planner": 0.01, "coder": 0.1, "reviewer": 0.4}


def job_log(env=None, command=None, summary=None):
    """A `gh run view --log` shaped log: env block, optional executed command, the fn stderr group and the evidence JSON."""
    rows = ["  " + f"{k}: {v}".rstrip() for k, v in (env or {}).items()]
    rows += ["mode=billable assignment=smoke candidate=" + "c" * 40 + " expected-tree=" + "d" * 40 + " workflow-ref=refs/heads/main workflow-commit=" + "e" * 40]
    if command:
        rows.append(command)
    rows += ["##[group]fn stderr (tail, scanned)", "done", "##[endgroup]"]
    body = summary if summary is not None else {"outcome": "success", "modelCalls": {"planner": 2, "coder": 20, "reviewer": 30}, "costUsd": COSTS,
                                                "budget": {"limitUsd": 8, "committedUsd": sum(COSTS.values()), "refused": 0}}
    rows += json.dumps(body, indent=2).splitlines()
    return "\n".join(f"smoke\tstep\t2026-12-25T22:00:00.0000000Z {r}" for r in rows) + "\n"


def record_from(log_text=None, state=None):
    with tempfile.TemporaryDirectory() as d:
        argv = []
        if log_text is not None:
            (pathlib.Path(d) / "run.log").write_text(log_text)
            argv += ["--job-log", str(pathlib.Path(d) / "run.log")]
        if state is not None:
            run = pathlib.Path(d) / "run"
            run.mkdir()
            (run / "state.json").write_text(json.dumps(state))
            argv += ["--run-dir", str(run)]
        argv += ["--json", str(pathlib.Path(d) / "out.json")]
        er.main(argv)
        return json.loads((pathlib.Path(d) / "out.json").read_text())


def kinds(record, field_prefix):
    return [p["kind"] for p in record["evidenceProblems"] if p["field"].startswith(field_prefix)]


class HeterogeneousModels(unittest.TestCase):
    def test_each_role_model_and_its_own_prices_are_recorded_separately(self):
        r = record_from(job_log(ENV_RC2, CMD_RC2))
        self.assertEqual({k: v["model"] for k, v in r["models"].items()}, {"planner": MINI, "coder": MINI, "reviewer": STRONG})
        self.assertEqual({v["source"] for v in r["models"].values()}, {"executed command"})
        sched, by_role = r["pricing"]["schedulesUsdPer1M"], r["pricing"]["scheduleByRole"]
        self.assertEqual(by_role, {"planner": MINI, "coder": MINI, "reviewer": STRONG})
        self.assertEqual((sched[STRONG]["inputPer1M"], sched[STRONG]["cachedInputPer1M"], sched[STRONG]["outputPer1M"]), (5.0, 0.5, 22.5))
        self.assertEqual((sched[MINI]["inputPer1M"], sched[MINI]["cachedInputPer1M"], sched[MINI]["outputPer1M"]), (0.75, 0.075, 4.5))
        self.assertEqual(sched[MINI]["longContext"], {"thresholdInputTokens": 272000.0, "inputPer1M": 1.5, "outputPer1M": 6.75})
        self.assertIsNone(sched[STRONG]["longContext"])
        # Settled cost and calls are kept per role; the only gap is tokens, which the job log does not print.
        self.assertEqual({k: v["settledCostUsd"] for k, v in r["usageByRole"].items()}, COSTS)
        self.assertEqual(r["usageByRole"]["reviewer"]["model"], STRONG)
        self.assertEqual([p["field"] for p in r["evidenceProblems"]], ["usage.tokens"])

    def test_the_run_state_supplies_per_role_tokens_and_is_authoritative_for_models(self):
        usage = {"planner": {"inputTokens": 10000, "cachedInputTokens": 0, "cacheWriteTokens": 0, "outputTokens": 1000, "costUsd": 0.012, "modelCalls": 2},
                 "coder": {"inputTokens": 100000, "cachedInputTokens": 40000, "cacheWriteTokens": 0, "outputTokens": 5000, "costUsd": 0.0723, "modelCalls": 20},
                 "reviewer": {"inputTokens": 50000, "cachedInputTokens": 10000, "cacheWriteTokens": 0, "outputTokens": 4000, "costUsd": 0.295, "modelCalls": 30}}
        state = {"outcome": "success", "models": {"planner": MINI, "coder": MINI, "reviewer": STRONG}, "usage": usage,
                 "budget": {"limitUsd": 8, "committedUsd": 0.012 + 0.0723 + 0.295, "refused": 0}}
        r = record_from(job_log(ENV_RC2, CMD_RC2, {"outcome": "success"}), state)
        self.assertEqual({v["source"] for v in r["models"].values()}, {"run state"})
        coder = r["usageByRole"]["coder"]
        self.assertEqual(coder["tokens"], {"inputTotal": 100000, "uncachedInput": 60000, "cachedInput": 40000, "cacheWrite": 0, "output": 5000})
        self.assertEqual(r["usageByRole"]["reviewer"]["settledCostUsd"], 0.295)
        # Reviewer at its flat configured rates: 40000*5 + 10000*0.5 + 4000*22.5 = 295000 / 1e6.
        self.assertEqual(r["usageByRole"]["reviewer"]["costBoundsUsd"], {"low": 0.295, "high": 0.295})
        self.assertEqual(r["evidenceProblems"], [])


class MissingMetadata(unittest.TestCase):
    def test_a_missing_reviewer_model_is_flagged_and_never_filled_with_the_coder_model(self):
        env = {k: v for k, v in ENV_RC2.items() if not k.startswith("REVIEWER_")}
        r = record_from(job_log(env, None))
        self.assertIsNone(r["models"]["reviewer"]["model"])
        self.assertNotEqual(r["usageByRole"]["reviewer"]["model"], MINI)
        self.assertIn("missing", kinds(r, "models.reviewer"))
        # Planner and coder come from the configuration only, and say so.
        self.assertEqual(r["models"]["coder"], {"model": MINI, "source": "workflow env (configured)"})
        self.assertIn("warning", kinds(r, "models.coder"))
        self.assertIsNone(r["pricing"]["scheduleByRole"]["reviewer"])

    def test_no_model_evidence_at_all_leaves_every_role_null(self):
        r = record_from(job_log({}, None))
        self.assertEqual({v["model"] for v in r["models"].values()}, {None})
        self.assertEqual(sorted(kinds(r, "models.")), ["missing"] * 3)
        self.assertIn("missing", kinds(r, "pricing"))

    def test_a_reviewer_on_another_model_without_its_own_prices_is_flagged(self):
        cmd = CMD_RC2.replace("--reviewer-price-input 5.00 --reviewer-price-output 22.50 --reviewer-price-cached 0.50 ", "")
        r = record_from(job_log({}, cmd))
        self.assertEqual(r["models"]["reviewer"]["model"], STRONG)
        self.assertIsNone(r["pricing"]["scheduleByRole"]["reviewer"])
        self.assertIn("missing", kinds(r, "pricing.reviewer"))

    def test_an_explicitly_empty_reviewer_setting_means_the_shared_model_as_the_workflow_runs_it(self):
        env = {k: v for k, v in ENV_RC2.items() if not k.startswith("REVIEWER_PRICE")} | {"REVIEWER_MODEL": ""}
        r = record_from(job_log(env, None))
        self.assertEqual(r["models"]["reviewer"], {"model": MINI, "source": "workflow env (configured)"})


class InconsistentEvidence(unittest.TestCase):
    def test_configured_and_executed_reviewer_models_that_disagree_are_flagged(self):
        cmd = CMD_RC2.replace(f"--reviewer-model {STRONG} --reviewer-price-input 5.00 --reviewer-price-output 22.50 --reviewer-price-cached 0.50 ", "")
        r = record_from(job_log(ENV_RC2, cmd))
        self.assertEqual(r["models"]["reviewer"], {"model": MINI, "source": "executed command"})
        self.assertIn("inconsistent", kinds(r, "models.reviewer"))

    def test_per_role_costs_that_do_not_sum_to_the_guard_total_are_flagged(self):
        body = {"outcome": "success", "costUsd": COSTS, "budget": {"limitUsd": 8, "committedUsd": 0.9, "refused": 0}}
        r = record_from(job_log(ENV_RC2, CMD_RC2, body))
        self.assertIn("inconsistent", kinds(r, "cost"))

    def test_a_separate_reviewer_schedule_for_the_shared_model_is_flagged(self):
        cmd = CMD_RC2.replace(f"--reviewer-model {STRONG} ", "")
        r = record_from(job_log({}, cmd))
        self.assertIn("inconsistent", kinds(r, "pricing.reviewer"))


class LongContextPricing(unittest.TestCase):
    def coder_record(self, settled):
        usage = {"coder": {"inputTokens": 400000, "cachedInputTokens": 100000, "cacheWriteTokens": 0, "outputTokens": 10000, "costUsd": settled, "modelCalls": 3}}
        state = {"outcome": "success", "models": {"planner": MINI, "coder": MINI, "reviewer": STRONG}, "usage": usage, "budget": {"committedUsd": settled}}
        return record_from(job_log({}, CMD_RC2, {"outcome": "success"}), state)

    def test_bounds_span_standard_and_long_rates_with_cached_input_scaled(self):
        r = self.coder_record(0.3)
        # Standard: 300000*0.75 + 100000*0.075 + 10000*4.50 = 277500 -> 0.2775. Long: 300000*1.50 + 100000*0.15 + 10000*6.75 = 532500 -> 0.5325.
        self.assertEqual(r["usageByRole"]["coder"]["costBoundsUsd"], {"low": 0.2775, "high": 0.5325})
        self.assertEqual(kinds(r, "usage.coder"), [])

    def test_a_settled_cost_below_the_standard_rate_minimum_is_inconsistent(self):
        self.assertEqual(kinds(self.coder_record(0.2), "usage.coder"), ["inconsistent"])

    def test_a_settled_cost_above_the_long_rate_maximum_is_a_warning(self):
        self.assertEqual(kinds(self.coder_record(0.6), "usage.coder"), ["warning"])


class PublicSafety(unittest.TestCase):
    def test_token_shaped_strings_never_reach_the_record(self):
        fake = "sk-" + "x" * 30  # synthetic, not a credential
        r = record_from(job_log(ENV_RC2 | {"MODEL": fake}, None))
        self.assertNotIn(fake, json.dumps(r))


if __name__ == "__main__":
    unittest.main()
