import copy
import unittest
from benchmark_compare import BASELINE, LUNA, compare


def outcome(classification, n=50):
    rows = [dict(task_id=f'task-{i}', state='REVIEW_REQUIRED', local_passed=True, model_rounds=1,
                 reserved_requests=1, independent_passed=12, independent_tests=12,
                 baseline_manifest_sha256=f'base-{i}', case_manifest_sha256=f'{classification}-{i}') for i in range(n)]
    return dict(classification=classification, results=rows, unattempted_tasks=[f'task-{i}' for i in range(n,50)],
                tasks_planned=50, tasks_attempted=n, local_passed=n, independent_accepted=n, independent_passed=n*12,
                independent_tests_planned=600, reserved_model_requests=n, extra_repair_requests=0,
                provider_contacts_recorded=n, reserved_micro_usd=n*7399, terminal_transport=False)


class ComparisonTests(unittest.TestCase):
    def test_full_comparison(self):
        r = compare(outcome(BASELINE), outcome(LUNA))
        self.assertEqual(r['matched_baseline_tasks'], 50)
        self.assertEqual(r['luna']['first_attempt_accepted'], 50)
        self.assertFalse(any(x['same_case_manifest'] for x in r['tasks']))
        self.assertIsNone(r['luna']['measured_provider_spend_usd'])

    def test_partial_and_manifest_mismatch(self):
        b = outcome(LUNA, 2)
        b['results'][0]['baseline_manifest_sha256'] = 'different'
        r = compare(outcome(BASELINE), b)
        self.assertEqual(r['matched_baseline_tasks'], 1)
        self.assertEqual(r['not_attempted_by_both'], 48)
        self.assertEqual(r['excluded_baseline_manifest_tasks'], ['task-0'])

    def test_repair_and_rejection(self):
        b = outcome(BASELINE)
        b['results'][0].update(state='INDEPENDENT_REJECTION', independent_passed=11)
        b['independent_accepted'] -= 1
        b['independent_passed'] -= 1
        l = outcome(LUNA)
        l['results'][0].update(model_rounds=2, reserved_requests=2)
        l['reserved_model_requests'] += 1
        l['extra_repair_requests'] += 1
        r = compare(b, l)
        self.assertEqual(r['luna_only_accepted'], 1)
        self.assertEqual(r['luna']['first_attempt_accepted'], 49)

    def test_invalid_evidence(self):
        a, b = outcome(BASELINE), outcome(LUNA)
        for key, value in [('classification', 'OFFLINE'), ('independent_accepted', 49), ('provider_contacts_recorded', 51)]:
            altered = copy.deepcopy(b)
            altered[key] = value
            with self.assertRaises(ValueError):
                compare(a, altered)
        b['results'][0]['task_id'] = 'other'
        with self.assertRaises(ValueError):
            compare(a, b)

    def test_does_not_export_private_fields(self):
        b = outcome(LUNA)
        b['results'][0]['private_source'] = 'PRIVATE_SENTINEL'
        self.assertNotIn('PRIVATE_SENTINEL', str(compare(outcome(BASELINE), b)))


if __name__ == '__main__':
    unittest.main()
