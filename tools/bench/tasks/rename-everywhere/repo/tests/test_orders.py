import unittest

from orders import calc_total


class Totals(unittest.TestCase):
    def test_tax(self):
        order = {"lines": [{"price": 10, "qty": 2}], "tax": 0.1}
        self.assertEqual(calc_total(order), 22.0)


if __name__ == "__main__":
    unittest.main()
