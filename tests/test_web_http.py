"""Real HTTP authorization and API routes, served by web.serve on an ephemeral loopback port."""
from http.client import HTTPConnection
from http.server import ThreadingHTTPServer
import json
import os
from pathlib import Path
import queue
from tempfile import TemporaryDirectory
import threading
import time
import unittest
from unittest.mock import patch

from jevmarket.dashboard import web
from jevmarket.providers.alpaca_market import AssetValidationUnavailable

try:
    from cryptography.hazmat.primitives.asymmetric import ec
    from jevmarket.dashboard import iap
except ImportError:  # The CI dependency guard turns this skip into a failure.
    iap = None


class LiveServer:
    """Run the production handler in a thread and talk to it over a real socket."""

    def __init__(self, test, env):
        self.tmp = TemporaryDirectory(ignore_cleanup_errors=True)
        test.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        created = queue.Queue()

        class Recording(ThreadingHTTPServer):
            daemon_threads = True

            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                created.put(self)

        for patcher in (patch.object(web, "ThreadingHTTPServer", Recording), patch.dict(os.environ, env),
                        patch.object(web.BaseHTTPRequestHandler, "log_message")):
            patcher.start()
            test.addCleanup(patcher.stop)
        for name in {"JEV_GATEWAY_SECRET", "JEV_OPERATORS", "JEV_IAP_AUDIENCE"} - set(env):
            os.environ.pop(name, None)  # patch.dict restores the caller's environment afterwards.
        thread = threading.Thread(target=web.serve, args=(self.root, 0, None, str(self.root / "alpaca.env")),
                                  daemon=True)
        thread.start()
        self.server = created.get(timeout=10)
        test.addCleanup(lambda: (self.server.shutdown(), thread.join(10)))
        self.port = self.server.server_address[1]

    def request(self, method, path, headers=None, body=None):
        connection = HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            body = response.read()
        finally:
            connection.close()
        kind = response.getheader("Content-Type", "")
        return response.status, json.loads(body) if kind.startswith("application/json") else body, response


class LocalModeTests(unittest.TestCase):
    def setUp(self):
        self.app = LiveServer(self, {})

    def get(self, path, **headers):
        status, body, _ = self.app.request("GET", path, headers)
        return status, body

    def test_workspace_assets_are_allowlisted_with_security_headers(self):
        status, body, response = self.app.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"/assets/insight-app.js", body)
        self.assertEqual((response.getheader("Cache-Control"), response.getheader("X-Frame-Options"),
                          response.getheader("X-Content-Type-Options")), ("no-store", "DENY", "nosniff"))
        self.assertEqual(self.get("/insight/")[0], 200)
        status, _, response = self.app.request("GET", "/assets/insight-app.js")
        self.assertEqual(status, 200)
        self.assertIn("javascript", response.getheader("Content-Type"))
        self.assertEqual(self.get("/assets/live-chart.js")[0], 200)
        self.assertEqual(self.get("/assets/insight-model.js"), (404, {"error": "missing"}))
        self.assertEqual(self.get("/assets/../pyproject.toml")[0], 404)

    def test_asset_search_is_authenticated_bounded_and_reports_provider_failure(self):
        item = dict(symbol="TSLA",name="Tesla, Inc.",exchange="NASDAQ")
        with patch.object(web.AssetDirectory,"search",return_value=[item]) as search:
            self.assertEqual(self.get("/api/assets/search?q=tesla"),(200,{"items":[item]}))
            search.assert_called_once_with("tesla")
            self.assertEqual(self.get("/api/assets/search?q=tesla",Host="evil.example"),(403,{"error":"forbidden"}))
            self.assertEqual(search.call_count,1)
        with patch.object(web.AssetDirectory,"search",side_effect=AssetValidationUnavailable):
            self.assertEqual(self.get("/api/assets/search?q=tesla"),(503,{"error":"validation_unavailable"}))
        self.assertEqual(self.get("/api/assets/search?q="+"x"*65),(400,{"error":"invalid_query"}))

    def test_loopback_host_is_required_without_gateway(self):
        self.assertEqual(self.get("/api/quotes", Host="evil.example"), (403, {"error": "forbidden"}))

    def test_operator_routes_are_denied_to_ordinary_users(self):
        status, body, _ = self.app.request("GET", "/control")
        self.assertEqual(status, 403)
        self.assertIn(b"<!doctype html>", body)
        self.assertEqual(self.get("/api/status"), (403, {"error": "forbidden"}))

    def test_read_routes_and_error_contract(self):
        status, body = self.get("/api/quotes")
        self.assertEqual(status, 200)
        self.assertEqual((body["user"], body["operator"], body["limit"]), ("local", False, 20))
        self.assertEqual([q["symbol"] for q in body["quotes"]], ["AAPL", "AMZN", "GOOGL", "META", "NFLX"])
        self.assertEqual(self.get("/api/chart?symbol=AAPL&range=5D"),
                         (200, {"rows": [], "version": None, "sessions": [], "reset": True}))
        self.assertEqual(self.get("/api/news"), (200, {"items": [], "cursor": 0, "more": False}))
        for path, expected in [("/api/chart?symbol=AAPL&range=2D", (400, {"error": "range"})),
                               ("/api/chart?symbol=NVDA", (404, {"error": "missing"})),
                               ("/api/chart?symbol=AAPL&format=bad", (400, {"error": "invalid"})),
                               ("/api/chart?symbol=AAPL&after=x", (400, {"error": "invalid"})),
                               ("/api/news?after=5", (400, {"error": "cursor"})),
                               ("/api/snapshot", (410, {"error": "use_quotes_chart_news"})),
                               ("/api/unknown", (404, {"error": "missing"}))]:
            with self.subTest(path):
                self.assertEqual(self.get(path), expected)
        self.assertEqual(self.app.request("PUT", "/api/quotes")[:2], (405, {"error": "method"}))

    def test_chart_returns_real_ohlcv_and_publication_time_over_http(self):
        from jevmarket.dashboard.store import connect
        from jevmarket.dashboard.personal import project
        with connect(self.app.root / "dashboard.sqlite") as db:
            db.execute("INSERT INTO bars(symbol,session,t,price,seq,open,high,low,volume) "
                       "VALUES('AAPL','2026-11-06','2026-11-06T14:30:00Z',102,7,100,103,99,12345)")
            db.execute("INSERT INTO jobs VALUES('r','s','2026-11-09T18:00:00Z',?,'done',.873)",
                       (json.dumps(dict(headline='Published earlier', summary='', symbols=['AAPL'],
                                        watchlist_symbols=['AAPL'], created_at='2026-11-06T14:30:15Z',
                                        publisher='Example Wire', url='https://example.com/news')),))
            project(db, 'r')
        for suffix, reset in [('', True), ('&after=6', False)]:
            self.assertEqual(self.get('/api/chart?symbol=AAPL' + suffix), (200, {
                'rows': [['2026-11-06T14:30:00Z', 102, '2026-11-06']],
                'version': 7, 'sessions': ['2026-11-06'], 'reset': reset}))
        status, body = self.get('/api/chart?symbol=AAPL&format=candles&after=6')
        self.assertEqual(status, 200)
        self.assertEqual(body['rows'], [['2026-11-06T14:30:00Z',100,103,99,102,12345,'2026-11-06']])
        self.assertEqual(body['version'], 7)
        self.assertEqual(body['prior_closes'], {'2026-11-06': None})
        for endpoint in ('/api/news', '/api/news?after=0'):
            item = self.get(endpoint)[1]['items'][0]
            self.assertEqual(item['published_at'], '2026-11-06T14:30:15Z')
            self.assertEqual(item['publisher'], 'Example Wire')
            self.assertEqual(item['url'], 'https://example.com/news')

    def test_watchlist_changes_require_action_header_and_provider_validation(self):
        action = {"X-Jev-Action": "watchlist"}
        self.assertEqual(self.app.request("PUT", "/api/watchlist/AMD")[:2], (403, {"error": "forbidden"}))
        self.assertEqual(self.app.request("PUT", "/api/watchlist/amd", action)[:2], (400, {"error": "invalid_symbol"}))
        with patch.object(web, "validate_asset", side_effect=AssetValidationUnavailable()):
            self.assertEqual(self.app.request("PUT", "/api/watchlist/AMD", action)[:2],
                             (503, {"error": "validation_unavailable"}))
        with patch.object(web, "validate_asset") as validate:
            for i in range(15):
                self.assertEqual(self.app.request("PUT", f"/api/watchlist/Z{i}", action)[0], 200)
            self.assertEqual(self.app.request("PUT", "/api/watchlist/AMD", action)[:2], (400, {"error": "limit"}))
            self.assertEqual(validate.call_count, 15)
        self.assertEqual(self.app.request("DELETE", "/api/watchlist/Z0", action)[:2], (200, {"ok": True}))
        symbols = [q["symbol"] for q in self.get("/api/quotes")[1]["quotes"]]
        self.assertEqual((len(symbols), "Z0" in symbols, "Z1" in symbols), (19, False, True))


class OperatorTests(unittest.TestCase):
    def test_local_operator_can_read_status_and_control(self):
        app = LiveServer(self, {"JEV_OPERATORS": "local"})
        status, body, _ = app.request("GET", "/api/status")
        self.assertEqual(status, 200)
        self.assertEqual(set(body), {"services", "workers", "bar_age", "pending_age", "jev_age", "queue"})
        self.assertEqual(app.request("GET", "/control")[0], 200)
        self.assertTrue(app.request("GET", "/api/quotes")[1]["operator"])


class GatewayTests(unittest.TestCase):
    SECRET = "gateway-secret"

    def setUp(self):
        self.app = LiveServer(self, {"JEV_GATEWAY_SECRET": self.SECRET, "JEV_OPERATORS": "ops,iap:subject",
                                     "JEV_IAP_AUDIENCE": "/projects/1/global/backendServices/2"})

    def as_user(self, method, path, user, **extra):
        headers = {"X-Jev-Gateway": self.SECRET, "X-Jev-User": user, **extra}
        return self.app.request(method, path, headers)[:2]

    def test_gateway_secret_and_identity_are_required(self):
        self.assertEqual(self.app.request("GET", "/api/quotes")[:2], (403, {"error": "forbidden"}))
        self.assertEqual(self.app.request("GET", "/api/quotes", {"X-Jev-Gateway": "wrong", "X-Jev-User": "a"})[:2],
                         (403, {"error": "forbidden"}))
        self.assertEqual(self.as_user("GET", "/api/quotes", ""), (401, {"error": "unauthorized"}))

    def test_memberships_are_isolated_per_account_but_collection_is_shared(self):
        with patch.object(web, "validate_asset"):
            self.assertEqual(self.as_user("PUT", "/api/watchlist/NVDA", "alice", **{"X-Jev-Action": "watchlist"}),
                             (200, {"ok": True}))
        alice = [q["symbol"] for q in self.as_user("GET", "/api/quotes", "alice")[1]["quotes"]]
        bob = [q["symbol"] for q in self.as_user("GET", "/api/quotes", "bob")[1]["quotes"]]
        self.assertIn("NVDA", alice)
        self.assertNotIn("NVDA", bob)
        self.assertEqual(self.as_user("GET", "/api/chart?symbol=NVDA", "bob"), (404, {"error": "missing"}))
        self.assertEqual(self.as_user("GET", "/api/chart?symbol=NVDA", "alice")[0], 200)

    def test_only_configured_gateway_operators_reach_status(self):
        self.assertEqual(self.as_user("GET", "/api/status", "alice"), (403, {"error": "forbidden"}))
        self.assertEqual(self.as_user("GET", "/api/status", "ops")[0], 200)

    @unittest.skipIf(iap is None, "requires requirements/iap.txt")
    def test_iap_reader_identity_is_verified_and_never_operator(self):
        key = ec.generate_private_key(ec.SECP256R1())
        now = int(time.time())
        claims = dict(iss=iap.ISSUER, aud="/projects/1/global/backendServices/2", sub="subject",
                      email="reader@columbia.edu", iat=now, exp=now + 300)
        with patch.object(iap, "key_provider") as provider:
            provider.return_value.get_signing_key_from_jwt.return_value.key = key.public_key()
            reader = {"X-Jev-Auth": "iap", "X-Goog-IAP-JWT-Assertion": iap.jwt.encode(claims, key, algorithm="ES256")}
            status, body = self.as_user("GET", "/api/quotes", "ops", **reader)
            self.assertEqual((status, body["user"], body["operator"]), (200, "reader@columbia.edu", False))
            self.assertEqual(self.as_user("GET", "/api/status", "ops", **reader), (403, {"error": "forbidden"}))
            expired = dict(reader, **{"X-Goog-IAP-JWT-Assertion": iap.jwt.encode(dict(claims, exp=now - 600), key,
                                                                                   algorithm="ES256")})
            self.assertEqual(self.as_user("GET", "/api/quotes", "ops", **expired), (401, {"error": "unauthorized"}))
            provider.return_value.get_signing_key_from_jwt.side_effect = iap.jwt.PyJWKClientConnectionError("down")
            self.assertEqual(self.as_user("GET", "/api/quotes", "ops", **reader),
                             (503, {"error": "identity_service_unavailable"}))
        self.assertEqual(self.as_user("GET", "/api/quotes", "ops", **{"X-Jev-Auth": "iap"}),
                         (401, {"error": "unauthorized"}))


if __name__ == "__main__":
    unittest.main()
