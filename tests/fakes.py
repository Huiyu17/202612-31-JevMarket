"""Deterministic provider substitutes shared by the backend suites."""
import io
import json
from urllib.error import HTTPError


class Response(io.BytesIO):
    """A urlopen() result that works as a context manager and with json.load."""

    def __init__(self, value):
        super().__init__(value if isinstance(value, bytes) else json.dumps(value).encode())


def http_error(code, headers=None):
    return HTTPError("https://provider.invalid", code, "fixture", headers or {}, None)


def news_payload(revision, story, updated, symbols=("AAPL",), headline=None, summary="news"):
    return json.dumps(dict(revision_id=revision, event_id=story, updated_at=updated,
                           headline=headline or revision, summary=summary,
                           symbols=list(symbols), watchlist_symbols=list(symbols)))


def jev_answer(p, score=3.25, model="test"):
    return dict(model=model, answers={"positive": {"type": "noul", "noul": p},
                                     "importance": {"type": "score", "score": score}},
                usage={"input_tokens": 1, "output_tokens": 1})
