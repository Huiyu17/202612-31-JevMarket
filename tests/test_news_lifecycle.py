"""Revision ordering, corrected news, quota charging, quote states and schema migration."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from fakes import news_payload, jev_answer
from jevmarket.dashboard import iap, news, personal, research
from jevmarket.dashboard.store import connect
from jevmarket.providers.jev import ProviderFailure


class AlphabetNewsTests(unittest.TestCase):
    def setUp(self):
        self.db = connect(":memory:")
        self.addCleanup(self.db.close)
        personal.ensure_user(self.db, "reader")  # GOOGL only
        self.client = Mock(model="test")
        self.client.evaluate.return_value = jev_answer(.8)
        self.at = "2026-12-08T16:00:00Z"

    def insert(self, revision, symbols, at=None):
        at = at or self.at
        with self.db:
            self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,'pending',NULL)",
                            (revision, "story", at, news_payload(revision, "story", at, symbols)))
            personal.project(self.db, revision)

    def page(self, after=None):
        return personal.news_page(self.db, "reader", after)

    def test_goog_only_source_reaches_googl_with_one_score_and_own_prices(self):
        self.insert("v1", ["GOOG"])
        pending, = self.page()["items"]
        self.assertEqual(pending["symbols"], ["GOOGL"])
        news.classify(self.db, self.client)
        done, = self.page(pending["seq"])["items"]
        self.assertEqual((done["symbols"], done["status"]), (["GOOGL"], "done"))
        self.assertIsNotNone(done["importance_score"])
        self.assertEqual(self.client.evaluate.call_args.args[0]["state"]["watchlist_symbols"], ["GOOG"])
        self.assertIsNone(self.db.execute("SELECT 1 FROM collection WHERE symbol='GOOG'").fetchone())
        for ticker, price in [("GOOG", 190), ("GOOGL", 180)]:
            self.db.execute("INSERT INTO bars(symbol,t,session,price,seq) VALUES(?,?,'2026-12-08',?,1)",
                            (ticker, self.at, price))
        self.db.commit()

        def ask(symbol):
            return research.evidence(self.db, "reader", dict(ticker=symbol, question="Why?",
                                     news=dict(id="story", revision="v1")))
        self.assertEqual(ask("GOOGL")["latest"]["price"], 180)
        with self.assertRaises(KeyError):
            ask("GOOG")
        personal.change_watch(self.db, "reader", "GOOG", True)
        self.assertEqual(ask("GOOG")["latest"]["price"], 190)
        both, = self.page()["items"]
        self.assertEqual(both["symbols"], ["GOOG", "GOOGL"])
        self.assertEqual(both["importance_score"], done["importance_score"])
        news.classify(self.db, self.client)
        self.client.evaluate.assert_called_once()

    def test_reverse_alias_retractions_and_existing_single_tag_audience(self):
        personal.change_watch(self.db, "reader", "GOOGL", False)
        personal.change_watch(self.db, "reader", "GOOG", True)
        self.insert("v1", ["GOOGL"])
        self.assertEqual([r[0] for r in self.db.execute("SELECT symbol FROM audience")], ["GOOGL"])
        first, = self.page()["items"]
        self.assertEqual(first["symbols"], ["GOOG"])
        news.classify(self.db, self.client)
        self.client.evaluate.assert_called_once()
        cursor = self.page()["cursor"]
        self.insert("v2", ["TSLA"], "2026-12-08T16:01:00Z")
        self.assertEqual(self.page(cursor)["items"], [dict(story="story", seq=cursor+1, symbols=[])])
        self.assertEqual(self.page()["items"], [])
        news.classify(self.db, self.client)
        self.client.evaluate.assert_called_once()

    def test_overlap_backfill_and_both_classes_share_one_revision(self):
        def download(_cred, path, start, end, context_start, symbols):
            self.assertEqual(symbols.count("GOOG"), 1)
            self.assertEqual(symbols.count("GOOGL"), 1)
            path.mkdir()
            item = news_payload("v1", "story", self.at, ["GOOG", "GOOGL"])
            (path / "corpus.jsonl").write_text(item)
        with patch.object(news, "download_news", side_effect=download):
            cursor = "2026-12-09T00:00:00Z"
            with self.db:
                self.db.execute("INSERT INTO cursor VALUES('news',?)", (cursor,))
            added = news.ingest_window(self.db, "fixture", ["GOOG", "GOOGL"], self.at, cursor)
            self.assertEqual(added, 1)
            news.ingest(self.db, "fixture")
            cursor = self.db.execute("SELECT value FROM cursor WHERE name='news'").fetchone()[0]
            personal.change_watch(self.db, "reader", "GOOG", True)
            for _ in range(2):
                added = news.ingest_window(self.db, "fixture", ["GOOG", "GOOGL"], self.at, cursor)
                self.assertEqual(added, 0)
                news.classify(self.db, self.client)
            self.assertEqual(self.db.execute("SELECT value FROM cursor WHERE name='news'").fetchone()[0], cursor)
            news.ingest(self.db, "fixture")
        news.classify(self.db, self.client)
        self.client.evaluate.assert_called_once()
        self.assertEqual(self.db.execute("SELECT count FROM attempts").fetchone()[0], 1)
        self.assertEqual(len(self.page()["items"]), 1)
        self.assertEqual(len(self.page(0)["items"]), 2)  # pending, then scored

    def test_unwatched_alphabet_cannot_spend_or_leak(self):
        personal.change_watch(self.db, "reader", "GOOGL", False)
        self.insert("v1", ["GOOG"])
        news.classify(self.db, self.client)
        self.client.evaluate.assert_not_called()
        self.assertEqual(self.page(0)["items"], [])
        self.assertEqual(self.page()["items"], [])


class RevisionTests(unittest.TestCase):
    def setUp(self):
        self.db = connect(":memory:")
        self.addCleanup(self.db.close)
        personal.ensure_user(self.db, "reader")

    def job(self, revision, updated, symbols=("AAPL",), status="done", p=.9):
        with self.db:
            self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?)",
                            (revision, "story", updated, news_payload(revision, "story", updated, symbols), status, p))
            personal.project(self.db, revision)

    def test_late_older_revision_never_replaces_the_current_story(self):
        self.job("v2", "2026-11-06T15:00:00Z")
        self.job("v1", "2026-11-06T14:00:00Z")
        items = personal.news_page(self.db, "reader", None)["items"]
        self.assertEqual([i["revision"] for i in items], ["v2"])
        self.assertEqual(self.db.execute("SELECT count(*) FROM feed").fetchone()[0], 1)

    def test_correction_that_drops_a_ticker_retracts_it_from_former_readers(self):
        self.job("v1", "2026-11-06T14:00:00Z", ("AAPL",))
        cursor = personal.news_page(self.db, "reader", None)["cursor"]
        self.job("v2", "2026-11-06T15:00:00Z", ("TSLA",))
        delta = personal.news_page(self.db, "reader", cursor)
        self.assertEqual(delta["items"], [dict(story="story", seq=2, symbols=[])])
        self.assertEqual(personal.news_page(self.db, "reader", None)["items"], [])

    def test_pending_and_review_items_have_no_polarity(self):
        self.job("v1", "2026-11-06T14:00:00Z", status="review", p=None)
        item, = personal.news_page(self.db, "reader", None)["items"]
        self.assertEqual((item["status"], item["polarity"], item["confidence"]), ("review", None, None))

    def test_delta_pages_are_bounded_and_resumable(self):
        for i in range(105):
            with self.db:
                rev = f"r{i:03d}"
                self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,'done',.6)",
                                (rev, rev, "2026-11-06T15:00:00Z", news_payload(rev, rev, "2026-11-06T15:00:00Z")))
                personal.project(self.db, rev)
        page = personal.news_page(self.db, "reader", 0)
        self.assertEqual((len(page["items"]), page["more"], page["cursor"]), (100, True, 100))
        rest = personal.news_page(self.db, "reader", page["cursor"])
        self.assertEqual((len(rest["items"]), rest["more"], rest["cursor"]), (5, False, 105))
        for cursor in (-1, 106):
            with self.subTest(cursor=cursor), self.assertRaisesRegex(ValueError, "cursor"):
                personal.news_page(self.db, "reader", cursor)


class MembershipTests(unittest.TestCase):
    def setUp(self):
        self.db = connect(":memory:")
        self.addCleanup(self.db.close)
        for user in ("one", "two"):
            personal.ensure_user(self.db, user)

    def test_shared_collection_is_released_only_by_the_last_watcher(self):
        personal.change_watch(self.db, "one", "AAPL", False)
        self.assertIsNotNone(self.db.execute("SELECT 1 FROM collection WHERE symbol='AAPL'").fetchone())
        personal.change_watch(self.db, "two", "AAPL", False)
        self.assertIsNone(self.db.execute("SELECT 1 FROM collection WHERE symbol='AAPL'").fetchone())
        personal.change_watch(self.db, "one", "AAPL", True)
        personal.change_watch(self.db, "one", "AAPL", True)
        self.assertEqual(self.db.execute("SELECT count(*) FROM watches WHERE symbol='AAPL'").fetchone()[0], 1)

    def test_symbol_validation_and_range_checks(self):
        for symbol in ("", "aapl", "TOO-LONG-1", "A B", "BRK..B"):
            with self.subTest(symbol=symbol), self.assertRaisesRegex(ValueError, "invalid_symbol"):
                personal.subscribe(self.db, "one", symbol)
        personal.subscribe(self.db, "one", "BRK.B")
        for fn in (personal.chart, personal.chart_delta):
            with self.subTest(fn.__name__), self.assertRaisesRegex(ValueError, "range"):
                fn(self.db, "one", "AAPL", "1Y")

    def test_quote_states_and_missing_prior_session_close(self):
        with self.db:
            self.db.execute("UPDATE collection SET through='2026-11-06T21:00:00Z' WHERE symbol IN ('AAPL','META','NFLX')")
            self.db.execute("UPDATE collection SET expected='2026-11-06T20:59:00Z' WHERE symbol='META'")
            self.db.executemany("INSERT INTO bars(symbol,session,t,price,seq) VALUES(?,?,?,?,?)",
                                [("AAPL", "2026-11-05", "2026-11-05T20:59:00Z", 100, 1),
                                 ("AAPL", "2026-11-06", "2026-11-06T20:59:00Z", 110, 2),
                                 ("META", "2026-11-06", "2026-11-06T20:00:00Z", 50, 3)])
            self.db.execute("INSERT INTO sessions VALUES('2026-11-05')")
        quotes = {q["symbol"]: q for q in personal.quotes(self.db, "one")}
        self.assertEqual(quotes["AAPL"]["state"], "ready")
        self.assertIsNone(quotes["AAPL"]["change"], "current session missing from the calendar")
        with self.db:
            self.db.execute("INSERT INTO sessions VALUES('2026-11-06')")
        quotes = {q["symbol"]: q for q in personal.quotes(self.db, "one")}
        self.assertAlmostEqual(quotes["AAPL"]["change"], 10)
        self.assertEqual((quotes["AAPL"]["version"], quotes["AAPL"]["price"]), (2, 110))
        self.assertEqual(quotes["META"]["state"], "loading", "bar older than the expected backfill")
        self.assertEqual(quotes["NFLX"]["state"], "empty")
        self.assertEqual(quotes["AMZN"]["state"], "loading", "never collected")


class ClassificationTests(unittest.TestCase):
    def setUp(self):
        self.db = connect(":memory:")
        self.addCleanup(self.db.close)
        personal.ensure_user(self.db, "reader")
        with self.db:
            for i, symbols in enumerate([("AAPL",), ("TSLA",), ("META",)]):
                rev = f"r{i}"
                self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,'pending',NULL)",
                                (rev, rev, f"2026-11-06T15:0{i}:00Z", news_payload(rev, rev, "x", symbols)))

    def status(self):
        return dict(self.db.execute("SELECT revision,status FROM jobs"))

    def spent(self):
        row = self.db.execute("SELECT count FROM attempts").fetchone()
        return row[0] if row else 0

    def test_quota_is_charged_before_dispatch_even_when_the_outcome_is_unknown(self):
        client = Mock(model="test")
        client.evaluate.side_effect = ProviderFailure("transport_outcome_unknown", ambiguous=True)
        with self.assertRaises(ProviderFailure):
            news.classify(self.db, client, daily_limit=5)
        self.assertEqual(self.spent(), 1)
        self.assertEqual(self.status()["r0"], "review")

    def test_retryable_rate_limit_returns_the_job_to_the_queue(self):
        client = Mock(model="test")
        client.evaluate.side_effect = ProviderFailure("http_429", retryable=True)
        with self.assertRaises(ProviderFailure):
            news.classify(self.db, client)
        self.assertEqual(self.status()["r0"], "pending")
        self.assertEqual(self.db.execute("SELECT count(*) FROM feed").fetchone()[0], 0)

    def test_only_watched_symbols_spend_budget_and_inputs_are_truncated(self):
        long = dict(json.loads(news_payload("r0", "r0", "x")), headline="h" * 2000, summary="s" * 9000)
        with self.db:
            self.db.execute("UPDATE jobs SET payload=? WHERE revision='r0'", (json.dumps(long),))
        client = Mock(model="test")
        client.evaluate.side_effect = [jev_answer(.2), jev_answer(.7)]
        news.classify(self.db, client, limit=5)
        self.assertEqual(self.status(), {"r0": "done", "r1": "pending", "r2": "done"})
        state = client.evaluate.call_args_list[0].args[0]["state"]
        self.assertEqual((len(state["headline"]), len(state["summary"])), (1200, 5000))
        self.assertEqual(self.spent(), 2)

    def test_exhausted_daily_budget_makes_no_provider_call(self):
        client = Mock(model="test")
        news.classify(self.db, client, daily_limit=0)
        client.evaluate.assert_not_called()

    def test_invalid_provider_answer_is_quarantined_for_review(self):
        client = Mock(model="test")
        client.evaluate.return_value = jev_answer(1.5)
        with self.assertRaisesRegex(ValueError, "probability"):
            news.classify(self.db, client)
        self.assertEqual(self.status()["r0"], "review")

    def test_ingest_routes_empty_text_to_review_without_spending_quota(self):
        def download(_cred, path, *_args):
            path.mkdir()
            item = dict(json.loads(news_payload("missing", "missing", "2026-11-06T12:00:00Z")),
                        headline="", summary="", model_text="")
            (path / "corpus.jsonl").write_text(json.dumps(item))
        with patch.object(news, "download_news", side_effect=download):
            news.ingest(self.db, "fixture")
        row = self.db.execute("SELECT status,probability FROM jobs WHERE revision='missing'").fetchone()
        self.assertEqual(tuple(row), ("review", None))
        client = Mock(model="test")
        client.evaluate.return_value = jev_answer(.6)
        news.classify(self.db, client)
        self.assertEqual(self.spent(), 2)  # Only the two watched, nonempty fixture reports.

    def test_ingest_without_watchers_makes_no_provider_request(self):
        with self.db:
            self.db.execute("DELETE FROM collection")
        with patch.object(news, "download_news") as download:
            news.ingest(self.db, "fixture")
        download.assert_not_called()
        self.assertIsNone(self.db.execute("SELECT 1 FROM cursor").fetchone())


class StoreTests(unittest.TestCase):
    def test_existing_v0_database_is_migrated_and_backfilled_once(self):
        with TemporaryDirectory(ignore_cleanup_errors=True) as folder:
            path = Path(folder) / "old.sqlite"
            with closing(sqlite3.connect(path)) as old, old:
                old.execute("CREATE TABLE jobs(revision TEXT PRIMARY KEY, story TEXT, updated TEXT, payload TEXT,"
                            " status TEXT, probability REAL)")
                old.execute("INSERT INTO jobs VALUES('r','s','2026-11-06T15:00:00Z',?,'done',.8)",
                            (news_payload("r", "s", "2026-11-06T15:00:00Z"),))
            with closing(connect(path)) as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 3)
                self.assertEqual(db.execute("SELECT story FROM latest").fetchone()[0], "s")
            with closing(connect(path)) as db:
                self.assertEqual(db.execute("SELECT count(*) FROM feed").fetchone()[0], 1)

    def test_status_reports_ages_and_queue(self):
        db = connect(":memory:")
        self.addCleanup(db.close)
        old = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
        with db:
            db.execute("INSERT INTO signals VALUES('market',?)", (old,))
            db.execute("INSERT INTO bars(symbol,session,t,price,seq) VALUES('AAPL','2026-11-06',?,1,1)", (old,))
            db.execute("INSERT INTO jobs VALUES('r','s',?,'{}','pending',NULL)", (old,))
        report = personal.status(db)
        self.assertGreaterEqual(report["workers"]["market"], 299)
        self.assertIsNone(report["workers"]["news"])
        self.assertGreaterEqual(report["bar_age"], 239)
        self.assertGreaterEqual(report["pending_age"], 299)
        self.assertEqual(report["queue"], {"pending": 1})


class KeyProviderTests(unittest.TestCase):
    def test_google_keys_are_cached_with_bounded_timeout(self):
        iap.key_provider.cache_clear()
        self.addCleanup(iap.key_provider.cache_clear)
        with patch.object(iap.jwt, "PyJWKClient") as client:
            self.assertIs(iap.key_provider(), iap.key_provider())
        client.assert_called_once_with(iap.KEYS, lifespan=3600, timeout=5)

    def test_missing_assertion_or_audience_is_rejected(self):
        for assertion, audience in (("", "aud"), ("token", None)):
            with self.subTest(assertion=assertion, audience=audience), self.assertRaisesRegex(ValueError, "Missing"):
                iap.reader_identity(assertion, audience)


if __name__ == "__main__":
    unittest.main()
