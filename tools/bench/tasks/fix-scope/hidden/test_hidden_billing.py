import unittest
from billing import apply_discount, total


class Discounts(unittest.TestCase):
    def test_percent(self):
        self.assertEqual(apply_discount(50.0, {"kind": "percent", "value": 10}), 45.0)
        self.assertEqual(apply_discount(80.0, {"kind": "percent", "value": 25}), 60.0)

    def test_fixed_unchanged(self):
        self.assertEqual(apply_discount(10.0, {"kind": "fixed", "value": 5}), 5.0)
        self.assertEqual(apply_discount(3.0, {"kind": "fixed", "value": 5}), 0)

    def test_total(self):
        items = [{"price": 20.0, "qty": 3}]
        self.assertEqual(total(items, {"kind": "percent", "value": 10}), 54.0)


if __name__ == "__main__":
    unittest.main()
