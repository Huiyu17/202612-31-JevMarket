"""Normalize provider revisions and record the text submitted to Jev."""
from html import unescape
from html.parser import HTMLParser
import re
import unicodedata

from ..events import TICKERS, digest, iso, timestamp

TEXT_POLICY = "headline-summary-html-whitespace-v2"


class _Text(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden += 1
        elif tag in ("br", "p", "div", "li"):
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden = max(0, self.hidden - 1)
        elif tag in ("p", "div", "li"):
            self.parts.append(" ")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def clean_text(value):
    if not isinstance(value, str):
        raise ValueError("News text must be a string")
    parser = _Text()
    parser.feed(value)
    # Flush buffered text ending in a potential character reference, e.g. R&D.
    parser.close()
    return re.sub(r"\s+", " ", unicodedata.normalize("NFC", unescape("".join(parser.parts)))).strip()


def normalize_news(raw, received_at, query_group="evaluation", watched=TICKERS):
    """Receipt is extraction time, never silently backdated to publication."""
    native_id = str(raw["id"])
    created, updated = timestamp(raw["created_at"]), timestamp(raw["updated_at"])
    if updated < created:
        raise ValueError("News update precedes creation")
    received = timestamp(received_at)
    if updated > received:
        raise ValueError("News version is from the future")
    headline, summary = clean_text(raw.get("headline", "")), clean_text(raw.get("summary", ""))
    text = headline if not summary or summary == headline else f"{headline}\n{summary}".strip()
    symbols = raw.get("symbols", [])
    if not isinstance(symbols, list) or any(not isinstance(x, str) for x in symbols):
        raise ValueError("Invalid news symbols")
    symbols = sorted(set(symbols))
    business = {k: raw.get(k) for k in ("headline", "summary", "content", "url", "author", "source")}
    business.update(created_at=iso(created), updated_at=iso(updated), symbols=symbols)
    event_id = digest(["alpaca", "news", str(raw.get("source", "")), native_id])
    return dict(schema_version="jev.news.v1", source="alpaca", native_id=native_id,
                publisher=raw.get("source"), event_id=event_id,
                revision_id=digest([event_id, business]),
                created_at=iso(created), updated_at=iso(updated), received_at=iso(received),
                available_at=iso(received), availability_basis="historical_extraction_receipt",
                capture_mode="retrospective_snapshot", query_group=query_group,
                symbols=symbols, watchlist_symbols=sorted(set(symbols) & set(watched)),
                sentiment_scope="document", multi_symbol=len(symbols) > 1,
                headline=headline, summary=summary, model_text=text,
                text_policy=TEXT_POLICY, input_hash=digest([TEXT_POLICY, text]),
                url=raw.get("url"), provider_object=raw)
