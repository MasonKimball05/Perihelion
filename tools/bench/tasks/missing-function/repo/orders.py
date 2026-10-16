from notify import send_email


def ship(order):
    order["status"] = "shipped"
    send_email(order["email"], "Your order has shipped", f"Order {order['id']} is on its way.")
    return order
