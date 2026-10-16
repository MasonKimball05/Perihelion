import unittest

from durations import parse_duration


class ParseDuration(unittest.TestCase):
    def test_units(self):
        self.assertEqual(parse_duration("2h"), 7200)
        self.assertEqual(parse_duration("5m"), 300)
        self.assertEqual(parse_duration("45s"), 45)

    def test_combined(self):
        self.assertEqual(parse_duration("1h30m"), 5400)

    def test_invalid(self):
        for bad in ["", "   ", "abc", "10", "1x", "1h abc"]:
            with self.assertRaises(ValueError):
                parse_duration(bad)
