import json
import sys

from stats.summary import summary_text
from utils import read_numbers


def summary_dict(numbers):
    return {"count": len(numbers), "mean": sum(numbers) / len(numbers), "min": min(numbers), "max": max(numbers)}


def main(argv):
    numbers = read_numbers(argv[1])
    if "--json" in argv[2:]:
        print(json.dumps(summary_dict(numbers)))
    else:
        print(summary_text(numbers))


if __name__ == "__main__":
    main(sys.argv)
