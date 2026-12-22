"""Public, candidate-controlled smoke tests (not the independent oracle)."""
import unittest
from calc import add, subtract


class CalculatorTests(unittest.TestCase):
    def test_add_preserved(self):
        self.assertEqual(add(4, 9), 13)
        self.assertEqual(add(-7, 3), -4)

    def test_subtract_public_examples(self):
        self.assertEqual(subtract(5, 3), 2)
        self.assertEqual(subtract(-1, 1), -2)


if __name__ == "__main__":
    unittest.main()
