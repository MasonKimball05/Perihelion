import unittest
from datetime import date

from dates import business_days


class BusinessDays(unittest.TestCase):
    def test_one_week(self):
        self.assertEqual(business_days(date(2026, 10, 12), date(2026, 10, 19)), 5)

    def test_weekend_only(self):
        self.assertEqual(business_days(date(2026, 10, 17), date(2026, 10, 19)), 0)


if __name__ == "__main__":
    unittest.main()
