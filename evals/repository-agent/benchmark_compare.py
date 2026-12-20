"""Read-only comparison of the two fifty-task live benchmark outcomes."""
import argparse
import json
from pathlib import Path

BASELINE = "LIVE_AI_SYNTHETIC_REPOSITORY_BENCHMARK_FIFTY_V2_NOT_EXTERNAL"
LUNA = "LIVE_AI_SYNTHETIC_REPOSITORY_LUNA_FIFTY_NOT_EXTERNAL"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def count(value):
    return type(value) is int and value >= 0


def accepted(row):
    return row["state"] == "REVIEW_REQUIRED"


def validate(outcome, classification):
    require(outcome["classification"] == classification, "wrong live benchmark classification")
    rows, missing = outcome["results"], outcome["unattempted_tasks"]
    require(type(rows) is list and type(missing) is list, "invalid task lists")
    ids = [r["task_id"] for r in rows] + missing
    require(all(type(i) is str and i for i in ids) and len(set(ids)) == len(ids) == 50,
            "invalid fifty-task cohort")
    for r in rows:
        require(r["state"] in {"REVIEW_REQUIRED", "INDEPENDENT_REJECTION", "INCOMPLETE"}, "invalid task state")
        require(type(r["local_passed"]) is bool, "invalid local status")
        require(all(count(r[k]) for k in ("model_rounds", "reserved_requests", "independent_passed", "independent_tests")), "invalid counts")
        require(r["independent_tests"] == 12 and r["independent_passed"] <= 12, "invalid independent test counts")
        require(r["reserved_requests"] <= r["model_rounds"] <= 3, "invalid round counts")
        if accepted(r):
            require(r["local_passed"] and r["independent_passed"] == 12 and r["reserved_requests"] > 0,
                    "inconsistent acceptance")
        else:
            require(r["independent_passed"] < 12, "inconsistent rejection")
    requests = sum(r["reserved_requests"] for r in rows)
    extra = sum(max(0, r["reserved_requests"] - 1) for r in rows)
    expected = dict(tasks_planned=50, tasks_attempted=len(rows), local_passed=sum(r["local_passed"] for r in rows),
                    independent_accepted=sum(accepted(r) for r in rows), independent_passed=sum(r["independent_passed"] for r in rows),
                    independent_tests_planned=600, reserved_model_requests=requests, extra_repair_requests=extra)
    require(all(type(outcome[k]) is int and outcome[k] == v for k, v in expected.items()), "summary totals disagree with task rows")
    require(requests <= 54 and extra <= 4, "request budget exceeded")
    require(count(outcome["provider_contacts_recorded"]) and outcome["provider_contacts_recorded"] <= requests, "invalid provider contact count")
    require(count(outcome["reserved_micro_usd"]) and type(outcome["terminal_transport"]) is bool, "invalid run metadata")
    metrics = {**expected, "first_attempt_accepted": sum(accepted(r) and r["model_rounds"] == r["reserved_requests"] == 1 for r in rows),
               "unattempted": len(missing), "provider_contacts_recorded": outcome["provider_contacts_recorded"],
               "reserved_micro_usd": outcome["reserved_micro_usd"], "terminal_transport": outcome["terminal_transport"],
               "measured_provider_spend_usd": None, "elapsed_seconds": None}
    return set(ids), {r["task_id"]: r for r in rows}, metrics


def compare(baseline, luna):
    a_ids, a, a_metrics = validate(baseline, BASELINE)
    b_ids, b, b_metrics = validate(luna, LUNA)
    require(a_ids == b_ids, "different task cohorts")
    paired = []
    excluded = []
    for task in sorted(a.keys() & b.keys()):
        x, y = a[task], b[task]
        manifest = x.get("baseline_manifest_sha256")
        if not manifest or manifest != y.get("baseline_manifest_sha256"):
            excluded.append(task)
            continue
        paired.append({"task_id": task, "baseline_state": x["state"], "luna_state": y["state"],
                       "same_case_manifest": bool(x.get("case_manifest_sha256")) and x.get("case_manifest_sha256") == y.get("case_manifest_sha256")})
    return {"classification": "OFFLINE_COMPARISON_OF_RECORDED_LIVE_OUTCOMES", "baseline": a_metrics, "luna": b_metrics,
            "matched_baseline_tasks": len(paired), "excluded_baseline_manifest_tasks": excluded,
            "not_attempted_by_both": 50 - len(a.keys() & b.keys()),
            "luna_only_accepted": sum(r["luna_state"] == "REVIEW_REQUIRED" and r["baseline_state"] != "REVIEW_REQUIRED" for r in paired),
            "baseline_only_accepted": sum(r["baseline_state"] == "REVIEW_REQUIRED" and r["luna_state"] != "REVIEW_REQUIRED" for r in paired),
            "tasks": paired,
            "limitations": ["Fresh held-out seeds: task matching does not imply identical acceptance cases.",
                            "Recorded outcomes are not independently authenticated by this tool.",
                            "Reservations are not measured spend; elapsed time and billing are unavailable in outcome summaries.",
                            "Incomplete and unattempted tasks are not interchangeable; synthetic tasks are not external repository performance."]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("luna", type=Path)
    args = parser.parse_args()
    try:
        report = compare(json.loads(args.baseline.read_text()), json.loads(args.luna.read_text()))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        parser.exit(1, "Invalid or unavailable benchmark outcome; no report emitted.\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
