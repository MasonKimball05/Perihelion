def order_total(order):
    """The order's total: each line's price times quantity, plus tax."""
    net = sum(line["price"] * line["qty"] for line in order["lines"])
    return round(net * (1 + order.get("tax", 0)), 2)
