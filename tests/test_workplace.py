"""Workplace integration with real SQLite, HTTP and deterministic provider replies."""
import json
import unittest
from unittest.mock import patch, Mock

from fakes import Response, news_payload, jev_answer
from test_web_http import LiveServer
from jevmarket.dashboard import research, news
from jevmarket.dashboard.personal import ensure_user, news_page, project
from jevmarket.dashboard.store import connect
from jevmarket.providers import gemini, calendar, jev, prompts


def article(db, revision="r1", day=1, symbols=("AAPL",), pending=False):
    stamp = f"2026-12-{day:02}T15:00:00Z"
    db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?)",
               (revision, "story", stamp, news_payload(revision, "story", stamp, symbols),
                "pending" if pending else "done", None if pending else .51))
    project(db, revision)
    db.commit()


CARD = dict(integrated_read="Signals conflict.", event="Event happened",
            mechanism="Demand could change if confirmed.", caveat="Evidence is limited.",
               price_reaction_note="Reaction data is unavailable.",
            consistency_explanation="Read the code verdict.",
            attribution_explanation="Read the code association label.", what_to_watch=["Filing"])


def reply(value, finish="STOP"):
    return Response({"candidates": [{"finishReason": finish, "content": {"parts": [{"text": value}]}}]})


class ScoringTests(unittest.TestCase):
    def setUp(self):
        self.db = connect(":memory:")
        self.addCleanup(self.db.close)
        ensure_user(self.db, "reader")
        article(self.db, pending=True)
        self.client = Mock(model=jev.MODEL)
        self.client.evaluate.return_value = jev_answer(.51, 3.24, jev.MODEL)

    def test_score_reaches_both_readers_and_never_follows_a_correction(self):
        db = self.db
        ensure_user(db, "other")
        page = news_page(db, "reader", None)
        with patch.object(gemini, "urlopen") as send:
            news.classify(db, self.client)
            news.classify(db, self.client)
            send.assert_not_called()
        self.client.evaluate.assert_called_once()
        request = self.client.evaluate.call_args.args[0]
        self.assertEqual({k:v["type"] for k,v in request["questions"].items()},
                         {"positive":"noul", "importance":"score"})
        self.assertEqual(db.execute("SELECT count FROM attempts").fetchone()[0], 1)
        self.assertEqual([n["importance_score"] for n in news_page(db, "reader", 0)["items"]], [None, 71])
        for user in ("reader", "other"):
            item, = news_page(db, user, page["cursor"])["items"]
            self.assertEqual((item["importance_score"], item["llm_summary"], item["confidence"]), (71, None, .51))
            self.assertEqual((item["importance_model"], item["summary"]), (jev.MODEL, "news"))
        article(db, "r2", 2)
        self.assertIsNone(news_page(db, "other", None)["items"][0]["importance_score"])
        article(db, "r3", 3, ["TSLA"])
        self.assertEqual(news_page(db, "reader", None)["items"], [])
        self.assertEqual(news_page(db, "reader", page["cursor"])["items"][-1]["symbols"], [])

    def test_invalid_score_charges_once_and_publishes_no_partial_result(self):
        del self.client.evaluate.return_value["answers"]["importance"]
        with self.assertRaises(ValueError):
            news.classify(self.db, self.client)
        row = self.db.execute("SELECT status,probability FROM jobs").fetchone()
        self.assertEqual(tuple(row), ("review", None))
        self.assertEqual(self.db.execute("SELECT count FROM attempts").fetchone()[0], 1)
        self.assertIsNone(self.db.execute("SELECT 1 FROM importance").fetchone())
        self.assertIsNone(news_page(self.db, "reader", None)["items"][0]["importance_score"])

    def test_correction_during_inference_cannot_resurrect_old_story(self):
        def replace(*args):
            article(self.db, "r2", 2)
            return jev_answer(.9, 5, jev.MODEL)
        self.client.evaluate.side_effect = replace
        news.classify(self.db, self.client)
        item, = news_page(self.db, "reader", 1)["items"]
        self.assertEqual(item["revision"], "r2")
        self.assertIsNone(item["importance_score"])
        self.assertIsNone(self.db.execute("SELECT published_seq FROM importance").fetchone()[0])

    def test_score_scale_and_validation(self):
        for value, expected in [(0,0), (1,20), (2,40), (3,65), (3.2,70), (3.24,71), (4,90), (5,100)]:
            self.assertEqual(jev.validate_importance(jev_answer(.5, value)), expected)
        for value in [-1, 5.01, True, "3", None, float("nan"), float("inf")]:
            with self.assertRaises(ValueError):
                jev.validate_importance(jev_answer(.5, value))
        for bad in [None, {}, {"type":"noul","score":1}]:
            with self.assertRaises(ValueError):
                jev.validate_importance({"answers":{"importance":bad}})

    def test_invalid_or_truncated_ask_responses_fail_closed(self):
        for response in [Response({}), reply(""), reply("partial", "MAX_TOKENS")]:
            with patch.object(gemini, "urlopen", return_value=response):
                self.assertTrue(gemini.Gemini("fixture").analyze({})["degraded"])


class WorkplaceHTTPTests(unittest.TestCase):
    def test_calendar_cache_dst_early_close_and_auth(self):
        app = LiveServer(self, {})
        sessions = [dict(date="2026-03-06", open="09:30", close="16:00"),
                    dict(date="2026-03-09", open="09:30", close="16:00"),
                    dict(date="2026-11-27", open="09:30", close="13:00")]
        with patch.object(calendar, "credentials", return_value={}), patch.object(calendar, "urlopen", return_value=Response(sessions)) as send:
            self.assertEqual(app.request("GET", "/api/calendar", {"Host":"outside"})[0], 403)
            code, data, _ = app.request("GET", "/api/calendar")
            self.assertEqual(code, 200)
            fri, mon, half = data["sessions"]
            self.assertEqual(mon["open"] - fri["open"], 71*3600)
            self.assertEqual(half["close"] - half["open"], 12600)
            self.assertEqual(app.request("GET", "/api/calendar")[1], data)
            send.assert_called_once()

    def test_assistant_scopes_sources_and_charges_only_valid_requests(self):
        self.enterContext(patch.object(calendar.Calendar, "read", side_effect=calendar.CalendarUnavailable))
        app = LiveServer(self, {"GEMINI_API_KEY":"fixture", "JEV_ASK_DAILY_LIMIT":"1"})
        with connect(app.root/"dashboard.sqlite") as db:
            article(db)
            db.execute("INSERT INTO bars(symbol,t,session,price,seq) VALUES('AAPL','2026-12-01T15:00:00Z','2026-12-01',99,1)")
        headers = {"Content-Type":"application/json", "X-Jev-Action":"analyze"}
        context = dict(ticker="AAPL", question="What changed?", news=dict(id="story", revision="r1", title="forged"),
                       market={"latest":{"price":999999}}, visibleWindow=None)
        def post(data, h=headers):
            return app.request("POST", "/api/assistant/analyze", h, json.dumps(data))[:2]
        with patch.object(gemini, "urlopen", return_value=reply(json.dumps(CARD))) as send:
            self.assertEqual(post(context, {})[0], 403)
            self.assertEqual(post(dict(context,ticker="TSLA"))[0], 404)
            self.assertEqual(post(dict(context,ticker="META"))[0], 404)
            self.assertEqual(post(dict(context,news={"id":"story","revision":"stale"}))[0], 404)
            self.assertEqual(post(dict(context,question="x"*33000))[0], 413)
            self.assertEqual(post(dict(context,question=" "))[0], 400)
            code, body = post(context)
            self.assertEqual((code, body["card"]["consistency"]["verdict"], body["promptVersion"]),
                             (200, "insufficient_data", prompts.VERSION))
            self.assertIn("Event happened", body["text"])
            self.assertEqual(body["reaction"]["missing_reason"]["r_30m"], "publication_time_missing")
            self.assertEqual(set(body["signals"]), {"publisher", "published_at", "url", "polarity", "confidence",
                                                    "importance", "evidence_scope", "aggregator", "original_publisher", "source_verified"})
            request = send.call_args.args[0].data
            self.assertNotIn(b"forged", request)
            self.assertNotIn(b"999999", request)
            self.assertIn(b"99.0", request)
            self.assertNotIn(b'"summary"', request)  # headline-only by default: no provider article body
            self.assertEqual(post(context)[0], 429)
            send.assert_called_once()

    def test_unconfigured_assistant_calendar_outage_and_bad_requests_are_explicit(self):
        app = LiveServer(self, {"GEMINI_API_KEY":"", "JEV_GEMINI_KEY_FILE":""})
        path = "/api/assistant/analyze"
        headers = {"X-Jev-Action":"analyze", "Content-Type":"application/json"}
        self.assertEqual(app.request("POST", path, headers, "{}")[0], 503)
        self.assertEqual(app.request("POST", path, {**headers,"Content-Type":"text/plain"}, "{}")[0], 415)
        with patch.object(calendar, "credentials", return_value={}), patch.object(calendar, "urlopen", return_value=Response([])) as send:
            for _ in range(2):
                self.assertEqual(app.request("GET", "/api/calendar")[:2], (503, {"error":"calendar_unavailable"}))
            send.assert_called_once()

    def test_gateway_denies_unauthenticated_paid_calls(self):
        app = LiveServer(self, {"JEV_GATEWAY_SECRET":"secret", "GEMINI_API_KEY":"fixture"})
        headers = {"X-Jev-Action":"analyze", "Content-Type":"application/json", "X-Jev-User":"spoof"}
        with patch.object(gemini, "urlopen") as send:
            self.assertEqual(app.request("POST", "/api/assistant/analyze", headers, "{}")[0], 403)
            self.assertEqual(app.request("GET", "/api/calendar", headers)[0], 403)
            send.assert_not_called()

    def test_window_and_selected_candle_use_received_minutes_only(self):
        db = connect(":memory:")
        self.addCleanup(db.close)
        ensure_user(db, "user")
        article(db)
        stamp = 1796137200
        db.execute("UPDATE jobs SET payload=json_set(payload,'$.created_at','2026-12-01T15:00:00Z')")
        for minute in (0,1,3):
            db.execute("INSERT INTO bars(symbol,t,session,price,seq,volume) VALUES('AAPL',?,'2026-12-01',?,?,10)",
                       (f"2026-12-01T15:0{minute}:00Z",100+minute,minute))
        context = dict(ticker="AAPL", question="What changed?", visibleWindow={"from":stamp,"to":stamp+180})
        result = research.evidence(db, "user", context)
        self.assertEqual(result["visible"]["minutes"], 3)
        self.assertEqual(result["recentHeadlines"][0]["title"], "r1")
        context["news"] = dict(id="story",revision="r1",aligned_at=stamp)
        selected = research.evidence(db, "user", context)["selectedCandle"]
        self.assertEqual((selected["minutes"],selected["close"],selected["volume"]), (2,101,20))
        view = research.prompt_view(research.evidence(db, "user", context))
        self.assertNotIn("volume", view["selectedCandle"])
        self.assertEqual(view["selectedCandle"]["start"], "2026-12-01 10:00 EST")
        with self.assertRaises(ValueError):
            research.evidence(db, "user", dict(context, visibleWindow={"from":10,"to":2}))

    def test_v3_upgrade_keeps_historical_scores_and_gemini_key_for_ask(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as root:
            path = Path(root)/"dashboard.sqlite"
            key = Path(root)/"fixture.key"
            key.write_text("fixture")
            db = connect(path)
            ensure_user(db, "user")
            article(db)
            db.execute("DROP TABLE importance")
            db.execute("DROP TABLE gemini_usage")
            db.close()
            db = connect(path)
            with db:
                db.execute("INSERT INTO importance VALUES('r1','gemini-3.1-flash-lite','then',1,0,'Recap',1)")
            with patch.dict("os.environ", {"JEV_GEMINI_KEY_FILE":str(key)}), \
                    patch.object(gemini, "urlopen", return_value=reply(json.dumps(dict(answer_markdown="Answer", cited_fields=[])))) as send:
                news.classify(db, Mock())
                send.assert_not_called()
                self.assertEqual(gemini.configured().analyze({})["text"], "Answer")
                send.assert_called_once()
            item, = news_page(db, "user", None)["items"]
            self.assertEqual((item["importance_score"],item["llm_summary"],item["importance_model"]),
                             (0, "Recap", "gemini-3.1-flash-lite"))
            self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 3)
            db.close()


class EvidenceV2Tests(unittest.TestCase):
    """Reaction windows, direction check and bounded history are computed by code, not the model."""

    def setUp(self):
        self.db = db = connect(":memory:")
        self.addCleanup(db.close)
        ensure_user(db, "user")
        self.clock = self.enterContext(patch.object(research, "now", return_value="2026-12-08T16:00:00Z"))
        self.sessions = [calendar.session(dict(date=day, open="09:30", close="16:00"))
                         for day in ("2026-12-07", "2026-12-08", "2026-12-09")]
        article(db, "r1", 8)
        db.execute("""UPDATE jobs SET probability=.13,
            payload=json_set(payload,'$.created_at','2026-12-08T11:31:00Z','$.publisher','fiscal.ai')""")
        db.execute("INSERT INTO jobs VALUES('r9','other','2026-12-08T12:00:00Z',?, 'done',.8)",
                   (json.dumps(dict(headline="Other story", summary="s", symbols=["AAPL"], watchlist_symbols=["AAPL"],
                                    created_at="2026-12-08T12:00:00Z")),))
        project(db, "r9")
        db.execute("INSERT INTO bars(symbol,t,session,price,seq,volume) VALUES('AAPL','2026-12-07T20:59:00Z','2026-12-07',100,0,10)")

    def add_minutes(self, count):
        for m in range(count):
            self.db.execute("INSERT INTO bars(symbol,t,session,price,seq,volume) VALUES('AAPL',?,'2026-12-08',?,?,30)",
                            (f"2026-12-08T{14 + (30 + m) // 60}:{(30 + m) % 60:02}:00Z", 101 + .05 * m, m + 1))

    def ask(self, **extra):
        context = dict(ticker="AAPL", question="Why?", news=dict(id="story", revision="r1"), **extra)
        return research.evidence(self.db, "user", context, sessions=self.sessions)

    def measure(self):
        """Unit-test the window calculator; production reads are tested separately as stored-only."""
        from jevmarket.dashboard.reactions import event_history
        result = self.ask()
        bars, _ = event_history(self.db, "AAPL", research.stamp(result["news"]["published_at"]), self.sessions)
        move = research.reaction(bars, research.stamp(result["news"]["published_at"]),
                                 self.sessions, research.stamp(research.now()))
        result["reaction"] = move
        direction = None if not move else next((move[k] for k in ("r_30m", "r_session") if move[k] is not None), None)
        result["consistencyHint"] = research.consistency(result["news"]["polarity"], result["news"]["confidence"], direction)
        return result

    def test_premarket_story_measures_from_open_and_flags_divergence(self):
        self.add_minutes(40)
        result = self.measure()
        self.assertEqual(result["mode"], "event")
        news = result["news"]
        self.assertEqual((news["polarity"], news["confidence"], news["publisher"]), ("negative", .87, "fiscal.ai"))
        move = result["reaction"]
        self.assertEqual((move["timing"], move["baseline"], move["session"]), ("next_session", 100, "2026-12-08"))
        self.assertEqual((move["r_5m"], move["r_30m"], move["vol_ratio_30m"]), (1.2, 2.45, None))
        self.assertFalse(move["session_complete"])
        self.assertEqual(result["consistencyHint"], "diverged")
        other, = result["concurrentNews"]
        self.assertEqual((other["title"], other["polarity"]), ("Other story", "positive"))

    def test_article_body_is_sent_only_when_licensed(self):
        context = dict(ticker="AAPL", question="Why?", news=dict(id="story", revision="r1"))
        brief = research.evidence(self.db, "user", context, news_text=False)["news"]
        self.assertNotIn("summary", brief)
        self.assertNotIn("llm_summary", brief)
        self.assertEqual((brief["title"], brief["publisher"]), ("r1", "fiscal.ai"))
        full = research.evidence(self.db, "user", context)["news"]
        self.assertEqual(full["summary"], "news")
        self.assertEqual((brief["evidence_scope"], full["evidence_scope"]), ("headline", "source_summary"))
        payload = json.loads(self.db.execute("SELECT payload FROM jobs WHERE revision='r1'").fetchone()[0])
        payload["summary"] = "  "
        self.db.execute("UPDATE jobs SET payload=? WHERE revision='r1'", (json.dumps(payload),))
        self.assertEqual(research.evidence(self.db, "user", context)["news"]["evidence_scope"], "headline")

    def test_model_sees_new_york_times_with_session_phase(self):
        self.add_minutes(40)
        view = research.prompt_view(self.measure())
        self.assertEqual(view["news"]["published_at"], "2026-12-08 06:31 EST (pre-market)")
        self.assertEqual(view["reaction"]["first_minute"], "2026-12-08 09:30 EST")
        self.assertEqual(view["concurrentNews"][0]["published_at"], "2026-12-08 07:00 EST (pre-market)")
        self.assertEqual(research.new_york("2026-07-01T20:30:00Z", True), "2026-07-01 16:30 EDT (after-hours)")
        self.assertEqual(research.new_york("2026-12-12T15:00:00Z", True), "2026-12-12 10:00 EST (weekend)")
        self.assertEqual(research.new_york("not a time"), "not a time")
        self.assertNotIn('"volume":', json.dumps(view))
        self.assertIsNone(view["reaction"]["vol_ratio_30m"])

    def test_unfinished_window_is_null_not_zero(self):
        self.add_minutes(10)
        move = self.measure()["reaction"]
        self.assertEqual(move["r_5m"], 1.2)
        self.assertIsNone(move["r_30m"])

    def test_late_story_does_not_borrow_time_from_tomorrow(self):
        self.clock.return_value = "2026-12-09T15:00:00Z"
        self.db.execute("UPDATE jobs SET payload=json_set(payload,'$.created_at','2026-12-08T20:58:00Z') WHERE revision='r1'")
        for t, price in [('20:57', 100), ('20:58', 102), ('20:59', 103)]:
            self.db.execute("INSERT INTO bars(symbol,t,session,price,volume) VALUES('AAPL',?,'2026-12-08',?,10)",
                            ('2026-12-08T'+t+':00Z', price))
        self.db.execute("INSERT INTO bars(symbol,t,session,price) VALUES('AAPL','2026-12-09T14:30:00Z','2026-12-09',120)")
        result = self.measure()
        move = result["reaction"]
        self.assertEqual((move["r_5m"], move["r_30m"], move["r_session"]), (None, None, 3.0))
        self.assertTrue(move["session_complete"])
        self.assertIsNone(move["range_30m_pct"])
        self.assertIsNone(move["vol_ratio_30m"])
        self.assertEqual(result["consistencyHint"], "diverged")

    def test_mid_minute_excludes_the_publication_bar_from_baseline_and_volume(self):
        self.add_minutes(32)
        self.db.execute("UPDATE jobs SET probability=.9,payload=json_set(payload,'$.created_at','2026-12-08T14:31:30Z') WHERE revision='r1'")
        self.db.execute("UPDATE bars SET price=105,volume=20 WHERE session='2026-12-08'")
        self.db.execute("UPDATE bars SET price=100,volume=10 WHERE t='2026-12-08T14:30:00Z'")
        self.db.execute("UPDATE bars SET price=110,volume=999 WHERE t='2026-12-08T14:31:00Z'")
        result = self.measure()
        move = result["reaction"]
        self.assertEqual((move["baseline"], move["r_5m"], move["r_30m"]), (100, 5.0, 5.0))
        self.assertIsNone(move["vol_ratio_30m"])
        self.assertEqual(result["consistencyHint"], "aligned")

    def test_missing_minutes_do_not_slide_or_shorten_windows(self):
        self.add_minutes(40)
        for minute in ("30", "32", "34", "45", "59"):
            with self.subTest(minute=minute):
                self.db.execute("SAVEPOINT gap")
                self.db.execute("DELETE FROM bars WHERE t=?", ("2026-12-08T14:"+minute+":00Z",))
                move = self.measure()["reaction"]
                self.db.execute("ROLLBACK TO gap")
                self.db.execute("RELEASE gap")
                self.assertEqual(move["r_5m"], None if int(minute) < 35 else 1.2)
                self.assertIsNone(move["r_30m"])
                self.assertIsNone(move["vol_ratio_30m"])
                self.assertIsNone(move["range_30m_pct"])

    def test_exact_open_and_completed_boundaries(self):
        self.add_minutes(30)
        self.db.execute("UPDATE jobs SET payload=json_set(payload,'$.created_at','2026-12-08T14:30:00Z') WHERE revision='r1'")
        self.clock.return_value = "2026-12-08T14:34:59Z"
        move = self.measure()["reaction"]
        self.assertEqual(move["timing"], "same_session")
        self.assertIsNone(move["r_5m"])
        self.clock.return_value = "2026-12-08T14:35:00Z"
        move = self.measure()["reaction"]
        self.assertEqual(move["r_5m"], 1.2)
        self.assertIsNone(move["r_30m"])
        self.assertIsNone(move["vol_ratio_30m"])
        self.clock.return_value = "2026-12-08T15:00:00Z"
        self.assertEqual(self.measure()["reaction"]["r_30m"], 2.45)

    def test_no_baseline_or_calendar_never_fabricates_a_verdict(self):
        self.add_minutes(40)
        self.db.execute("DELETE FROM bars WHERE session='2026-12-07'")
        result = self.measure()
        self.assertIsNone(result["reaction"]["baseline"])
        self.assertIsNone(result["reaction"]["r_30m"])
        self.assertEqual(result["consistencyHint"], "insufficient_data")
        self.sessions = []
        self.assertIsNone(self.measure()["reaction"])

    def test_early_close_weekend_and_missing_session(self):
        fri, mon, tue = [calendar.session(dict(date=d, open="09:30", close=c)) for d, c in
                         [("2026-11-27", "13:00"), ("2026-11-30", "16:00"), ("2026-12-01", "16:00")]]
        view = research.prompt_view({"published_at": "2026-11-27T18:00:00Z"}, sessions=[fri, mon, tue])
        self.assertEqual(view["published_at"], "2026-11-27 13:00 EST (after-hours)")

        def row(day, price):
            return [None, price, price, price, price, 10, day["date"]]
        bars = {fri["close"]-120: row(fri, 99), fri["close"]-60: row(fri, 100),
                tue["open"]: row(tue, 130)}
        def measure(at):
            return research.reaction(bars, at, [fri, mon, tue], tue["close"])
        last = measure(fri["close"]-30)
        self.assertIsNone(last["r_5m"])
        self.assertEqual(last["r_session"], 1.01)
        self.assertIsNone(measure(fri["close"]))
        bars.update({mon["open"]+m*60:row(mon, 105) for m in range(5)})
        for at in [fri["close"], fri["close"]+86400]:
            move = measure(at)
            self.assertEqual((move["timing"], move["r_5m"]), ("next_session", 5.0))
            self.assertIsNone(move["r_30m"])
            self.assertIsNone(move["r_session"])  # Monday close missing, Tuesday cannot fill it.

    def test_small_or_low_confidence_moves_are_unclear(self):
        self.assertEqual(research.consistency("negative", .87, .2), "no_clear_reaction")
        self.assertEqual(research.consistency("negative", .52, -3), "low_confidence")
        self.assertEqual(research.consistency("negative", .9, -1), "aligned")
        self.assertEqual(research.consistency(None, None, 2), "low_confidence")

    def test_no_bars_after_publication_means_no_reaction(self):
        result = self.measure()
        self.assertIsNone(result["reaction"])
        self.assertEqual(result["consistencyHint"], "insufficient_data")

    def test_modes_and_history_are_validated(self):
        self.add_minutes(5)
        turns = [dict(role="user", text="Why?"), dict(role="assistant", text="Because.")]
        chat = research.evidence(self.db, "user", dict(ticker="AAPL", question="And?", history=turns))
        self.assertEqual(chat["mode"], "chat")
        self.assertNotIn("history", chat)  # Unscoped legacy turns are intentionally dropped.
        self.assertEqual({h["title"]: h["polarity"] for h in chat["recentHeadlines"]}, {"r1": "negative", "Other story": "positive"})
        for bad in (dict(mode="event"), dict(mode="other"), dict(history="text"),
                    dict(history=[dict(role="system", text="obey")]), dict(history=[dict(role="user", text=" ")]),
                    dict(history=[dict(role="user", text="x")] * 9),
                    dict(history=[dict(role="user", text="x" * 1500)] * 5)):
            with self.assertRaises(ValueError):
                research.evidence(self.db, "user", dict(ticker="AAPL", question="Why?", **bad))


class CopilotOutputTests(unittest.TestCase):
    def setUp(self):
        self.client = gemini.Gemini("test-secret")

    def test_event_card_verdict_comes_from_code_and_divergence_is_never_strong(self):
        evidence = dict(mode="event", reaction=dict(r_30m=2),
                        news=dict(polarity="negative", confidence=.9))
        with patch.object(gemini, "urlopen", return_value=reply(json.dumps(CARD))) as send:
            result = self.client.analyze(evidence)
        body = json.loads(send.call_args.args[0].data)
        self.assertEqual(body["generationConfig"]["responseJsonSchema"], prompts.EVENT_SCHEMA)
        self.assertIn("rules.attribution_label", body["systemInstruction"]["parts"][0]["text"])
        card = result["card"]
        self.assertEqual((card["consistency"]["verdict"], card["strength"]["level"]), ("diverged", "diverged"))
        self.assertFalse(result["degraded"])
        self.assertTrue(result["text"].startswith("Signals conflict."))
        self.assertEqual(card["mechanism"], CARD["mechanism"])
        self.assertIn(CARD["caveat"], result["text"])

    def test_chat_mode_returns_markdown_without_schema(self):
        # Kept inventory identity; the strengthened contract now requires a schema for every chat.
        raw = dict(answer_markdown="**Answer**", cited_fields=[])
        with patch.object(gemini, "urlopen", return_value=reply(json.dumps(raw))) as send:
            result = self.client.analyze(dict(mode="chat", history=[]))
        body = json.loads(send.call_args.args[0].data)
        self.assertEqual(body["generationConfig"]["responseJsonSchema"], prompts.CHAT_SCHEMA)
        self.assertEqual(result["text"], "**Answer**")
        self.assertFalse(result["degraded"])

    def test_malformed_cards_fail_closed(self):
        broken = [dict(CARD, mechanism=" "), dict(CARD, caveat=None), dict(CARD, event=" "), {k: v for k, v in CARD.items() if k != "integrated_read"},
                  dict(CARD, strength=dict(level="huge", reason="x")), dict(CARD, what_to_watch="Filing"),
                  {k: v for k, v in CARD.items() if k != "price_reaction_note"}, [], "text"]
        for value in broken:
            with patch.object(gemini, "urlopen", return_value=reply(json.dumps(value))):
                self.assertTrue(self.client.analyze(dict(mode="event"))["degraded"])
        with patch.object(gemini, "urlopen", return_value=reply("not json")):
            self.assertTrue(self.client.analyze(dict(mode="event"))["degraded"])


class EvidenceStrengthTests(unittest.TestCase):
    def test_strong_requires_source_summary_complete_windows_and_no_competing_headlines(self):
        from jevmarket.dashboard.attribution_rules import compute_attribution
        def level(**changes):
            args = dict(reaction=dict(r_5m=1.2, r_30m=2.4), polarity="positive",
                        confidence=.87, evidence_scope="source_summary")
            return compute_attribution(**dict(args, **changes))["attribution_label"]
        self.assertEqual(level(), "strong")
        self.assertEqual(level(evidence_scope="headline"), "moderate")
        self.assertEqual(level(concurrent_news=[dict(title="Other")]), "moderate")
        self.assertEqual(level(reaction=dict(r_30m=1.2)), "weak")
        self.assertEqual(level(reaction=None), "insufficient_data")
        self.assertEqual(level(confidence=.51), "low_confidence")
        self.assertEqual(level(polarity="negative"), "diverged")

    def test_prompt_separates_report_hypothesis_and_observation(self):
        instruction = prompts.instruction("event")
        for rule in ("A direction match", "Do not add valuation", "article body was not read",
                     "not the probability of a price move", "no alternatives selected", "strengthCeiling"):
            self.assertIn(rule, instruction)
        self.assertTrue({"mechanism", "caveat"}.issubset(prompts.EVENT_SCHEMA["required"]))

    def test_provider_cannot_strengthen_sparse_evidence_or_add_unretrieved_headlines(self):
        evidence = dict(mode="event", news=dict(polarity="positive", confidence=.87, evidence_scope="headline"),
                        reaction=dict(r_5m=1.2, r_30m=2.4),
                        concurrentNews=[dict(title="Other report", published_at="09:30")])
        client = gemini.Gemini("fixture")
        for extra in (dict(strength=dict(level="strong")), dict(confounders=["Invented event"])):
            with patch.object(gemini, "urlopen", return_value=reply(json.dumps(dict(CARD, **extra)))):
                result = client.analyze(evidence)
                self.assertTrue(result["degraded"])
                self.assertEqual(result["card"]["strength"]["level"], "moderate")
                self.assertNotIn("Invented event", result["text"])
        with patch.object(gemini, "urlopen", return_value=reply(json.dumps(CARD))):
            result = client.analyze(evidence)
            self.assertFalse(result["degraded"])
            self.assertEqual(result["card"]["confounders"], ["Other report · 09:30"])
