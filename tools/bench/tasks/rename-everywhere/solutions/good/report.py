import orders


def daily_revenue(all_orders):
    return round(sum(orders.order_total(o) for o in all_orders), 2)
