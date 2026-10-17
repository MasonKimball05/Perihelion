import unittest

from audit import log_login_failure


class LoginFailure(unittest.TestCase):
    def test_one_warning_with_details(self):
        with self.assertLogs("security", level="DEBUG") as cm:
            log_login_failure("alice", "10.0.0.5")
        self.assertEqual(len(cm.records), 1)
        self.assertEqual(cm.records[0].levelname, "WARNING")
        self.assertIn("alice", cm.records[0].getMessage())
        self.assertIn("10.0.0.5", cm.records[0].getMessage())
