from datetime import date, timedelta


def business_days(start, end):
    """Weekdays from start up to but not including end."""
    days = 0
    d = start
    while d < end:
        if d.weekday() < 5:
            days += 1
        d += timedelta(days=1)
    return days
