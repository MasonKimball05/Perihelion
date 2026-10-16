"""Order totals for the shop."""


def subtotal(items):
    total = 0
    for item in items:
        total = total + item["price"] * item["qty"]
    return total


def apply_discount(amount, discount):
    """discount is {"kind": "percent", "value": 10} or {"kind": "fixed", "value": 5}."""
    if discount["kind"] == "percent":
        return round(amount * (1 - discount["value"] / 100), 2)
    if discount["kind"] == "fixed":
        return round(max(0, amount - discount["value"]), 2)
    return amount


def shipping(amount):
    if amount >= 50:
        return 0
    else:
        return 4.99


def total(items, discount=None):
    amount = subtotal(items)
    if discount is not None:
        amount = apply_discount(amount, discount)
    return round(amount + shipping(amount), 2)
