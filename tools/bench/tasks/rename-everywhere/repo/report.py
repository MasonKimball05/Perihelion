import orders


def daily_revenue(all_orders):
    return round(sum(orders.calc_total(o) for o in all_orders), 2)
