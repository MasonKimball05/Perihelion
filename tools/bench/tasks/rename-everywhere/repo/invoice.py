from orders import calc_total


def invoice_line(order):
    return f"Order {order['id']}: ${calc_total(order):.2f}"
