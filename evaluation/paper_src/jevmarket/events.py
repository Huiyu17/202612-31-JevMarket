"""Provider bars -> versioned events; transport identity is separate from content."""
import hashlib
import json
from datetime import datetime, timedelta, timezone
from decimal import Decimal

TICKERS = ("META", "AAPL", "AMZN", "NFLX", "GOOGL")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def timestamp(value):
    t = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if t.tzinfo is None: raise ValueError("Timestamp needs a timezone")
    return t.astimezone(timezone.utc)


def iso(value):
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize(raw, feed, run_id, collector_seq, entity_seq, evaluate=True,
              mode="retrospective_snapshot", received_at=None, symbols=TICKERS):
    if raw.get("T") not in ("b", "u"): raise ValueError("Expected bar or updatedBar")
    if raw.get("S") not in symbols: raise ValueError("Unexpected instrument")
    t = timestamp(raw["t"])
    if t.second or t.microsecond: raise ValueError("Bar timestamp must be minute aligned")
    prices = {}
    for name, field in [("open", "o"), ("high", "h"), ("low", "l"), ("close", "c"), ("vwap", "vw")]:
        d = Decimal(str(raw[field]))
        if not d.is_finite() or d <= 0: raise ValueError("Invalid price")
        if max(0, -d.as_tuple().exponent) > 8: raise ValueError("Price exceeds eight fractional digits")
        prices[name] = format(d.normalize(), "f")
    if not (Decimal(prices["low"]) <= min(Decimal(prices["open"]), Decimal(prices["close"]))
            <= max(Decimal(prices["open"]), Decimal(prices["close"])) <= Decimal(prices["high"])):
        raise ValueError("Inconsistent OHLC")
    counts = {}
    for name, field in [("volume", "v"), ("trade_count", "n")]:
        d = Decimal(str(raw[field]))
        if not d.is_finite() or d != d.to_integral_value() or not 0 <= d <= 2**63 - 1:
            raise ValueError("Invalid count")
        counts[name] = int(d)
    bar_start, bar_end = iso(t), iso(t + timedelta(minutes=1))
    event_id = digest(["alpaca", "stocks", feed, "raw", raw["S"], "1Min", bar_start])
    business = dict(**prices, **counts)
    revision_id = digest([event_id, business])
    return dict(schema_version="jev.bar.v1", source="alpaca", dataset="stocks", feed=feed,
                adjustment="raw", symbol=raw["S"], event_id=event_id, revision_id=revision_id,
                delivery_id=digest([run_id, collector_seq]), run_id=run_id,
                collector_seq=collector_seq, entity_seq=entity_seq,
                provider_type=raw["T"], capture_mode=mode, evaluate=evaluate,
                bar_start=bar_start, bar_end=bar_end,
                available_at=received_at if mode == "live" else bar_end,
                received_at=received_at or iso(datetime.now(timezone.utc)),
                availability_basis="recorded_receipt" if mode == "live" else "simulated_minute_close",
                bar=business, provider_object=raw)
