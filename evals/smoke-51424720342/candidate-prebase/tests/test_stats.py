import unittest

from csvstats.stats import summarize


class StatsTests(unittest.TestCase):
    def test_numeric_and_text(self):
        summary = summarize([["1", "a"], ["2", "b"], ["", "b"]], ["age", "name"])
        self.assertEqual(summary["age"].kind, "numeric")
        self.assertEqual(summary["age"].count, 2)
        self.assertEqual(summary["age"].missing, 1)
        self.assertEqual(summary["age"].minimum, 1)
        self.assertEqual(summary["age"].maximum, 2)
        self.assertEqual(summary["age"].mean, 1.5)
        self.assertEqual(summary["name"].kind, "text")
        self.assertEqual(summary["name"].distinct, 2)
        self.assertEqual(summary["name"].most_frequent, "b")

    def test_tie_breaks_by_first(self):
        summary = summarize([["x"], ["y"], ["y"], ["x"]], ["city"])
        self.assertEqual(summary["city"].most_frequent, "x")

    def test_noncanonical_numbers_stay_text(self):
        self.assertEqual(summarize([["nan"], ["1"]], ["x"])["x"].kind, "text")
        self.assertEqual(summarize([["1e2"], ["2"]], ["x"])["x"].kind, "text")

    def test_header_only_summary(self):
        summary = summarize([], ["a", "b"])
        self.assertEqual(summary["a"].count, 0)
        self.assertEqual(summary["a"].missing, 0)
        self.assertIsNone(summary["a"].minimum)
        self.assertIsNone(summary["a"].maximum)
        self.assertIsNone(summary["a"].mean)


if __name__ == "__main__":
    unittest.main()
