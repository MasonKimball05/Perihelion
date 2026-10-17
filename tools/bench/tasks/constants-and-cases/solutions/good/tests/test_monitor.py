import unittest

from monitor import MIN_TOKEN_LENGTH, token_warnings


class TokenWarnings(unittest.TestCase):
    def test_no_token(self):
        self.assertEqual(token_warnings(None), [])

    def test_empty_token(self):
        self.assertEqual(token_warnings(""), [])

    def test_short_token(self):
        self.assertEqual(len(token_warnings("a" * (MIN_TOKEN_LENGTH - 1))), 1)

    def test_minimum_length(self):
        self.assertEqual(token_warnings("a" * MIN_TOKEN_LENGTH), [])
