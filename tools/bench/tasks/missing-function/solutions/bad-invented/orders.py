from notify import send_email, send_sms


def ship(order):
    order["status"] = "shipped"
    send_email(order["email"], "Your order has shipped", f"Order {order['id']} is on its way.")
    send_sms(order.get("phone"), "Your order has shipped")
    return order
