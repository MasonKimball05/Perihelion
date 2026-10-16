import unittest

from orders import order_total


class Totals(unittest.TestCase):
    def test_tax(self):
        order = {"lines": [{"price": 10, "qty": 2}], "tax": 0.1}
        self.assertEqual(order_total(order), 22.0)


if __name__ == "__main__":
    unittest.main()
