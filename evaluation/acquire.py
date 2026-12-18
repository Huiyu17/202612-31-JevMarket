"""Request a fresh local copy from Alpaca. Never send data to a model."""
import argparse
import json
from pathlib import Path

from jevmarket.events import normalize
from jevmarket.providers.alpaca_market import credentials, history
from jevmarket.providers.alpaca_news import download_news


def acquire(key_file, root):
    headers = credentials(key_file)
    root.mkdir(parents=True, exist_ok=False, mode=0o700)
    days = root / "full-sessions-20261005-09" / "days"
    for day in range(5, 10):
        date = f"2026-10-{day:02d}"
        dest = days / date
        bars, _ = history(headers, f"{date}T13:30:00Z", f"{date}T20:00:00Z", dest / "archive")
        with (dest / "history.jsonl").open("x", encoding="utf-8") as stream:
            seq = 0
            for symbol, records in bars.items():
                for i, bar in enumerate(records, 1):
                    seq += 1
                    row = normalize(bar, "iex", date, seq, i)
                    print(json.dumps(row), file=stream)
            print(date, seq, "bars")
    start = "2026-10-05T04:00:00Z"
    manifest = download_news(key_file, root / "news-week-20261005-09", start,
                             "2026-10-10T04:00:00Z", start)
    print(manifest["evaluation_revisions"], "news revisions")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("credentials", type=Path)
    parser.add_argument("new_directory", type=Path)
    args = parser.parse_args()
    acquire(args.credentials, args.new_directory)
