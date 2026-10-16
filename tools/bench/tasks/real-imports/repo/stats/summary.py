def summary_dict(numbers):
    """Count, mean, min and max of a list of numbers."""
    return {"count": len(numbers), "mean": sum(numbers) / len(numbers), "min": min(numbers), "max": max(numbers)}


def summary_text(numbers):
    s = summary_dict(numbers)
    return f"{s['count']} numbers, mean {s['mean']:.2f}, min {s['min']}, max {s['max']}"
