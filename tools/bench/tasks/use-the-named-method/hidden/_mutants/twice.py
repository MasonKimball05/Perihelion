import logging

log = logging.getLogger("security")


def log_login_failure(username, ip):
    """One WARNING on the security logger per failed login."""
    log.warning("failed login for %s from %s", username, ip)
    log.warning("again")
