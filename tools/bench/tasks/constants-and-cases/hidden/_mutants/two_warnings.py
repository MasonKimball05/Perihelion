MIN_TOKEN_LENGTH = 32


def token_warnings(token):
    """Warnings about the monitor token: a set token shorter than MIN_TOKEN_LENGTH is ignored, so say so."""
    if token and len(token) < MIN_TOKEN_LENGTH:
        return ["short", f"token is {len(token)} characters; it needs at least {MIN_TOKEN_LENGTH}"]
    return []
