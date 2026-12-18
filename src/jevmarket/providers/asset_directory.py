"""Bounded, cached stock/company search over Alpaca's public instrument catalog."""
import json
import re
import threading
import time
from urllib.request import Request, urlopen

from .alpaca_market import AssetValidationUnavailable, credentials

SYMBOL = re.compile(r"[A-Z][A-Z0-9]{0,8}(?:[.\-][A-Z0-9]{1,3})?", re.ASCII)


class AssetDirectory:
    """One catalog per serving process; no provider request for an empty query."""

    def __init__(self, credential_path):
        self.credential_path = credential_path
        self._items = None
        self._expires = 0
        self._retry_after = 0
        self._lock = threading.Lock()

    def search(self, query):
        query = query.strip()
        if len(query) > 64 or any(ord(c) < 32 for c in query):
            raise ValueError("invalid_query")
        if not query:
            return []
        with self._lock:
            now = time.monotonic()
            if now < self._retry_after:
                raise AssetValidationUnavailable()
            if self._items is None or now >= self._expires:
                try:
                    request = Request("https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity",
                                      headers=credentials(self.credential_path))
                    with urlopen(request, timeout=8) as response:
                        catalog = json.load(response)
                    if not isinstance(catalog, list):
                        raise ValueError("Invalid catalog")
                    items = {}
                    for row in catalog:
                        if not isinstance(row, dict) or row.get("status") != "active" or row.get("class") != "us_equity":
                            continue
                        symbol, name = row.get("symbol"), row.get("name")
                        if not isinstance(symbol, str) or not SYMBOL.fullmatch(symbol) or not isinstance(name, str):
                            continue
                        items[symbol] = dict(symbol=symbol, name=name[:200], exchange=str(row.get("exchange", ""))[:24])
                    self._items = list(items.values())
                    self._expires = now + 300
                except (OSError, ValueError):
                    # Outages are not evidence that the user's ticker is invalid.
                    self._retry_after = now + 10
                    raise AssetValidationUnavailable() from None
            needle = query.casefold()
            matches = [r for r in self._items if needle in r["symbol"].casefold() or needle in r["name"].casefold()]
            def rank(row):
                symbol, name = row["symbol"].casefold(), row["name"].casefold()
                return (0 if symbol == needle else 1 if symbol.startswith(needle) else 2 if name.startswith(needle) else 3,
                        len(row["symbol"]), row["symbol"])
            return sorted(matches, key=rank)[:10]
