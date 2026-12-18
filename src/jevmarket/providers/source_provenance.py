"""Separate aggregator identity from verified original-publisher identity."""
from urllib.parse import urlsplit
from ..attribution_config import CONFIG


def source_provenance(source, url):
    url = url.strip() if isinstance(url, str) else None
    try:
        parsed = urlsplit(url or "")
        domain = (parsed.hostname or "").lower().removeprefix("www.")
        _ = parsed.port  # Validate malformed ports as well as host syntax.
        safe = parsed.scheme in ("https", "http") and bool(domain) and not parsed.username and not parsed.password
    except ValueError:
        domain, safe = "", False
    name = source.strip() if isinstance(source, str) and source.strip() else None
    entry = CONFIG["sources"].get((name or "").lower(), {})
    aggregator = name if entry.get("kind") == "aggregator" else None
    original = next((publisher for publisher, domains in CONFIG["publishers"].items()
                     if domain in domains), None) if safe else None
    if not aggregator and safe and domain in entry.get("domains", []):
        original = name
    return dict(aggregator=aggregator, original_publisher=original,
                source_verified=bool(original), url=url if safe else None,
                source_missing_reason=None if original else "publisher_relationship_unverified")
