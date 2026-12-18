"""Paginated Alpaca IEX minute bars and server-side request headers."""
import json
import hashlib
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from ..events import TICKERS, digest, timestamp


def credentials(path):
    values = {}
    for line in Path(path).read_text().splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip("\"'")
    headers = {"APCA-API-KEY-ID": values.get("APCA_API_KEY_ID", ""),
               "APCA-API-SECRET-KEY": values.get("APCA_API_SECRET_KEY", "")}
    if not all(headers.values()): raise ValueError("Missing Alpaca credential field")
    return headers


def history(headers, start, end, archive, symbols=TICKERS):
    params = dict(symbols=",".join(symbols), timeframe="1Min", feed="iex",
                  start=start, end=end, adjustment="raw", sort="asc", limit=10000)
    results = {s: [] for s in symbols}
    pages, seen = [], set()
    while True:
        request = Request("https://data.alpaca.markets/v2/stocks/bars?" + urlencode(params), headers=headers)
        try:
            with urlopen(request, timeout=30) as response:
                data = response.read()
        except HTTPError as error:
            raise RuntimeError(f"Alpaca historical request failed: HTTP {error.code}") from None
        result = json.loads(data)
        page_path = archive / f"page-{len(pages):03d}.json"
        page_path.parent.mkdir(parents=True, exist_ok=True)
        page_path.write_bytes(data)
        pages.append(dict(file=str(page_path), response_sha256=hashlib.sha256(data).hexdigest(),
                          canonical_payload_sha256=digest(result)))
        for symbol, bars in result.get("bars", {}).items():
            if symbol not in results: raise ValueError("Unexpected source symbol")
            for bar in bars:
                # Alpaca historical end can include the boundary; enforce half-open scope.
                if timestamp(start) <= timestamp(bar["t"]) < timestamp(end):
                    results[symbol].append(dict(bar, T="b", S=symbol))
        token = result.get("next_page_token")
        if not token: break
        if token in seen: raise RuntimeError("Alpaca repeated a pagination token")
        seen.add(token)
        params["page_token"] = token
    return results, dict(query={k: v for k, v in params.items() if k != "page_token"}, pages=pages)


class AssetValidationUnavailable(RuntimeError):
    """Provider could not establish whether a symbol is valid."""


def validate_asset(symbol, credential_path):
    """Accept active US equities only; never treat a provider outage as a bad symbol."""
    from urllib.error import URLError
    from urllib.parse import quote
    try:
        request = Request('https://paper-api.alpaca.markets/v2/assets/' + quote(symbol, safe=''),
                          headers=credentials(credential_path))
        with urlopen(request, timeout=8) as response:
            asset = json.load(response)
    except HTTPError as exc:
        if exc.code == 404:
            raise ValueError('invalid_symbol') from None
        raise AssetValidationUnavailable() from None
    except (OSError, URLError, ValueError):
        raise AssetValidationUnavailable() from None
    if not isinstance(asset, dict):
        raise AssetValidationUnavailable()
    if asset.get('symbol') != symbol or asset.get('class') != 'us_equity' or asset.get('status') != 'active':
        raise ValueError('invalid_symbol')
