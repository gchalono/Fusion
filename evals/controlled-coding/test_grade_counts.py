import io
import unittest
from grade_counts import CountingResult


class GradeCountTests(unittest.TestCase):
    def test_multiple_failed_subtests_count_one_failed_parent(self):
        class Cases(unittest.TestCase):
            def test_many(self):
                for n in range(9):
                    with self.subTest(n=n): self.fail('synthetic')
            def test_pass(self):
                self.assertTrue(True)
        outcome=unittest.TextTestRunner(stream=io.StringIO(),resultclass=CountingResult).run(
            unittest.defaultTestLoader.loadTestsFromTestCase(Cases))
        self.assertEqual(outcome.testsRun,2)
        self.assertEqual(len(outcome.failures),9)
        self.assertEqual(outcome.passed_cases,1)
        self.assertFalse(outcome.wasSuccessful())

    def test_skipped_case_and_skipped_subtest_not_counted_as_passed(self):
        class Cases(unittest.TestCase):
            @unittest.skip('synthetic')
            def test_skip(self): pass
            def test_subskip(self):
                with self.subTest(n=1): self.skipTest('synthetic')
            def test_pass(self): pass
        outcome=unittest.TextTestRunner(stream=io.StringIO(),resultclass=CountingResult).run(
            unittest.defaultTestLoader.loadTestsFromTestCase(Cases))
        self.assertEqual(outcome.testsRun,3)
        self.assertEqual(outcome.passed_cases,1)
        self.assertTrue(outcome.wasSuccessful())
