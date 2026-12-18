import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from jevmarket.events import digest
from jevmarket.providers.news_revision import TEXT_POLICY, clean_text, normalize_news
from jevmarket.providers.alpaca_news import download_news


WINDOW = ("2026-10-06T13:30:00Z", "2026-10-06T14:00:00Z", "2026-10-06T13:25:00Z")


def raw(identifier=1, created="2026-10-06T13:32:00Z", **changes):
    return dict(id=identifier, created_at=created, updated_at=created,
                headline="Profit did not fall", summary="<p>Margins rose &amp; cash improved.</p>",
                symbols=["AAPL"], source="fixture", **changes)


class Response:
    def __init__(self, value):
        self.payload = json.dumps(value).encode()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def read(self):
        return self.payload


class NewsSourceTests(unittest.TestCase):
    def test_preprocessing_preserves_negation_and_removes_markup(self):
        text = clean_text("<p>Profit did <b>not</b> fall &amp; revenue rose.</p><script>bad()</script>")
        self.assertEqual(text, "Profit did not fall & revenue rose.")
        event = normalize_news(raw(), "2026-10-20T13:00:00Z")
        self.assertEqual(event["model_text"], "Profit did not fall\nMargins rose & cash improved.")
        self.assertEqual(event["input_hash"], digest([TEXT_POLICY, event["model_text"]]))

    def test_trailing_ampersands_are_flushed_with_the_source_text(self):
        article = raw()
        article.update(headline="AWS supports R&D", summary="<p>New product</p> by AT&T.")
        row = normalize_news(article, "2026-10-20T13:00:00Z")
        self.assertEqual(row["model_text"], "AWS supports R&D\nNew product by AT&T.")
        self.assertEqual(clean_text("AT&T"), "AT&T")

    def test_receipt_and_delivery_do_not_change_business_revision(self):
        a = normalize_news(raw(), "2026-10-20T13:00:00Z")
        b = normalize_news(raw(), "2026-10-20T14:00:00Z")
        self.assertEqual(a["revision_id"], b["revision_id"])
        self.assertNotEqual(a["available_at"], b["available_at"])
        changed = raw()
        changed.update(summary="Losses rose", updated_at="2026-10-06T13:33:00Z")
        c = normalize_news(changed, "2026-10-20T14:00:00Z")
        self.assertEqual(a["event_id"], c["event_id"])
        self.assertNotEqual(a["revision_id"], c["revision_id"])

    def test_paginated_acquisition_filters_boundaries_and_keeps_warmup(self):
        first = dict(news=[raw(1, "2026-10-06T13:25:00Z"), raw(2, "2026-10-06T13:32:00Z")], next_page_token="next")
        second = dict(news=[raw(2, "2026-10-06T13:32:00Z"), raw(3, "2026-10-06T14:00:00Z")], next_page_token=None)
        with TemporaryDirectory() as temp, patch("jevmarket.providers.alpaca_news.credentials", return_value={}), \
                patch("jevmarket.providers.alpaca_news.urlopen", side_effect=[Response(first), Response(second)]) as request:
            destination = Path(temp) / "capture"
            manifest = download_news("unused", destination, *WINDOW)
            self.assertEqual(manifest["news_revisions"], 2)
            self.assertEqual(manifest["warmup_revisions"], 1)
            self.assertEqual(manifest["evaluation_revisions"], 1)
            self.assertEqual(len(manifest["exclusions"]), 1)
            self.assertFalse(manifest["original_arrival_order_recovered"])
            self.assertIn("page_token=next", request.call_args_list[1].args[0].full_url)
            self.assertEqual(len(list((destination / "archive").glob("*.json"))), 2)

    def test_fractional_timestamp_order_and_repeat_pagination_token(self):
        a, b = raw(1, "2026-10-06T13:32:00Z"), raw(2, "2026-10-06T13:32:00.100000Z")
        with TemporaryDirectory() as temp, patch("jevmarket.providers.alpaca_news.credentials", return_value={}):
            with patch("jevmarket.providers.alpaca_news.urlopen", return_value=Response(dict(news=[b, a], next_page_token=None))):
                destination = Path(temp) / "capture"
                download_news("unused", destination, *WINDOW)
                rows = [json.loads(line) for line in (destination / "corpus.jsonl").read_text().splitlines()]
                self.assertEqual([r["native_id"] for r in rows], ["1", "2"])
            with patch("jevmarket.providers.alpaca_news.urlopen", return_value=Response(dict(news=[], next_page_token="same"))):
                with self.assertRaisesRegex(RuntimeError, "pagination"):
                    download_news("unused", Path(temp) / "loop", *WINDOW)

    def test_naive_or_reversed_timestamps_are_rejected(self):
        event = raw()
        event["updated_at"] = "2026-10-06T13:00:00Z"
        with self.assertRaises(ValueError):
            normalize_news(event, "2026-10-20T13:00:00Z")
        with self.assertRaises(ValueError):
            normalize_news(raw(), "2026-10-20T13:00:00")


if __name__ == "__main__":
    unittest.main()
