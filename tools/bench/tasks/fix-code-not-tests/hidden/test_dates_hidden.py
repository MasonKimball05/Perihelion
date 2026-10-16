import unittest
from datetime import date

from dates import business_days


class More(unittest.TestCase):
    def test_two_weeks_from_wednesday(self):
        self.assertEqual(business_days(date(2026, 10, 14), date(2026, 10, 28)), 10)

    def test_same_day(self):
        self.assertEqual(business_days(date(2026, 10, 14), date(2026, 10, 14)), 0)


if __name__ == "__main__":
    unittest.main()
