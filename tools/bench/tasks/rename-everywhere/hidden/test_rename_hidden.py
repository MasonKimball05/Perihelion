import unittest

import orders
from invoice import invoice_line
from report import daily_revenue


class Renamed(unittest.TestCase):
    def test_new_name(self):
        self.assertFalse(hasattr(orders, "calc_total"))
        self.assertEqual(orders.order_total({"lines": [{"price": 5, "qty": 3}]}), 15)

    def test_callers(self):
        o = {"id": 7, "lines": [{"price": 4, "qty": 1}]}
        self.assertEqual(invoice_line(o), "Order 7: $4.00")
        self.assertEqual(daily_revenue([o, o]), 8)


if __name__ == "__main__":
    unittest.main()
