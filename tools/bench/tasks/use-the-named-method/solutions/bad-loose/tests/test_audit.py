import unittest

from audit import log_login_failure


class LoginFailure(unittest.TestCase):
    def test_logs_something(self):
        with self.assertLogs() as cm:
            log_login_failure("alice", "10.0.0.5")
        self.assertIn("alice", cm.output[0])
