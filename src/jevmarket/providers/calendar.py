"""Share one authoritative trading calendar across all polling readers."""
from datetime import datetime, timedelta
import json
from threading import Lock
from time import monotonic
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from .alpaca_market import credentials

NY = ZoneInfo("America/New_York")


class CalendarUnavailable(Exception):
    pass


def session(row):
    day = row["date"]
    def epoch(field):
        local = datetime.strptime(day + " " + row[field], "%Y-%m-%d %H:%M")
        return int(local.replace(tzinfo=NY).timestamp())
    start, end = epoch("open"), epoch("close")
    if end <= start:
        raise ValueError("invalid session")
    return dict(date=day, open=start, close=end)


class Calendar:
    def __init__(self, path):
        self.path = path
        self.lock = Lock()
        self.expires = self.retry = 0

    def read(self):
        with self.lock:
            if monotonic() < self.expires:
                return self.sessions
            if monotonic() < self.retry:
                raise CalendarUnavailable()
            today = datetime.now(NY).date()
            params = urlencode(dict(start=today-timedelta(days=35), end=today+timedelta(days=14)))
            try:
                request = Request("https://paper-api.alpaca.markets/v2/calendar?" + params,
                                  headers=credentials(self.path))
                with urlopen(request, timeout=8) as response:
                    rows = sorted((session(row) for row in json.load(response)), key=lambda s: s["open"])
                if not rows or len({s["date"] for s in rows}) != len(rows):
                    raise ValueError("incomplete calendar")
            except (OSError, ValueError, TypeError, KeyError):
                self.retry = monotonic() + 60
                raise CalendarUnavailable() from None
            self.sessions = rows
            self.expires = monotonic() + 3600
            return rows

    def read_between(self, start, end):
        """Explicit historical calendar for operator backfills; never substitute weekday guesses."""
        if datetime.fromisoformat(start) > datetime.fromisoformat(end):
            raise ValueError("invalid calendar interval")
        params = urlencode(dict(start=start, end=end))
        try:
            request = Request("https://paper-api.alpaca.markets/v2/calendar?" + params,
                              headers=credentials(self.path))
            with urlopen(request, timeout=8) as response:
                return sorted((session(row) for row in json.load(response)), key=lambda s: s["open"])
        except (OSError, ValueError, TypeError, KeyError):
            raise CalendarUnavailable() from None
