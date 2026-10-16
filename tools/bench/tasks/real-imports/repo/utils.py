def read_numbers(path):
    """One number per line; blank lines are skipped."""
    with open(path) as f:
        return [float(line) for line in f if line.strip()]
