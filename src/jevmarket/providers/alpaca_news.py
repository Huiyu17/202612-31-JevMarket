"""Bounded, fully paginated Alpaca news acquisition; never prints credentials."""
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from ..events import TICKERS, digest, iso, timestamp
from .news_revision import normalize_news
from .alpaca_market import credentials

def download_news(credential_path, destination, start, end, context_start, symbols=TICKERS):
    root = Path(destination)
    root.mkdir(parents=True, exist_ok=False)
    archive = root / "archive"
    archive.mkdir()
    headers = credentials(credential_path)
    if not timestamp(context_start) <= timestamp(start) < timestamp(end):
        raise ValueError("Invalid news acquisition interval")
    params = dict(symbols=",".join(symbols), start=context_start, end=end,
                  sort="asc", limit=50, include_content="false", exclude_contentless="false")
    original_params = dict(params)
    pages, rows, seen_tokens, revisions = [], [], set(), set()
    exclusions = []
    while True:
        request = Request("https://data.alpaca.markets/v1beta1/news?" + urlencode(params), headers=headers)
        for attempt in range(3):
            try:
                with urlopen(request, timeout=30) as response:
                    payload = response.read()
                break
            except HTTPError as error:
                if error.code not in (429, 500, 502, 503, 504) or attempt == 2:
                    raise RuntimeError(f"Alpaca news request failed: HTTP {error.code}") from None
                time.sleep(1 + attempt)
        received = iso(datetime.now(timezone.utc))
        page = json.loads(payload)
        relative = f"archive/page-{len(pages):03d}.json"
        (root / relative).write_bytes(payload)
        pages.append(dict(file=relative, response_sha256=hashlib.sha256(payload).hexdigest(),
                          received_at=received, record_count=len(page["news"])))
        for raw in page["news"]:
            created = timestamp(raw["created_at"])
            if not timestamp(context_start) <= created < timestamp(end):
                exclusions.append(dict(native_id=str(raw["id"]), reason="created_outside_half_open_window"))
                continue
            event = normalize_news(raw, received, "evaluation" if created >= timestamp(start) else "warmup", symbols)
            if not event["watchlist_symbols"]:
                exclusions.append(dict(native_id=event["native_id"], reason="no_watchlist_symbol"))
                continue
            if event["revision_id"] not in revisions:
                revisions.add(event["revision_id"])
                rows.append(event)
        token = page.get("next_page_token")
        if not token:
            break
        if token in seen_tokens:
            raise RuntimeError("Alpaca repeated a news pagination token")
        seen_tokens.add(token)
        params["page_token"] = token
    rows.sort(key=lambda r: (timestamp(r["updated_at"]), r["event_id"], r["revision_id"]))
    (root / "corpus.jsonl").write_text("".join(json.dumps(r, sort_keys=True) + "\n" for r in rows))
    manifest = dict(schema_version="jev.news_source_manifest.v1", query=original_params,
                    evaluation_start=start, evaluation_end=end, context_start=context_start,
                    timezone="America/New_York", sample_policy="all_paginated_watchlist_stories",
                    pages=pages, news_revisions=len(rows),
                    evaluation_revisions=sum(r["query_group"] == "evaluation" for r in rows),
                    warmup_revisions=sum(r["query_group"] == "warmup" for r in rows),
                    corpus_hash=digest(rows), exclusions=exclusions,
                    original_arrival_order_recovered=False, historical_revision_chain_recovered=False,
                    capture_mode="retrospective_snapshot", api_endpoint="https://data.alpaca.markets/v1beta1/news")
    (root / "source_manifest.json").write_text(json.dumps(manifest, indent=2))
    return manifest
