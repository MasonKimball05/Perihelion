from orders import order_total


def invoice_line(order):
    return f"Order {order['id']}: ${order_total(order):.2f}"
