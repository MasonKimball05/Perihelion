import sys

from stats.summary import summary_text
from utils import read_numbers


def main(argv):
    numbers = read_numbers(argv[1])
    print(summary_text(numbers))


if __name__ == "__main__":
    main(sys.argv)
