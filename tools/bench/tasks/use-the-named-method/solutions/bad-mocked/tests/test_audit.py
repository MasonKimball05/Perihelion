import unittest
from unittest.mock import patch

import audit


class LoginFailure(unittest.TestCase):
    @patch("audit.log")
    def test_one_warning_with_details(self, log):
        audit.log_login_failure("alice", "10.0.0.5")
        log.warning.assert_called_once()
        args = log.warning.call_args[0]
        self.assertIn("alice", args)
        self.assertIn("10.0.0.5", args)
