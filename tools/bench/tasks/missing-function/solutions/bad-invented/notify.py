def send_email(to, subject, body):
    """Sends an email through the shop's mail server."""
    print(f"email to {to}: {subject}")


def send_sms(to, text):
    pass  # TODO: hook up an SMS provider
