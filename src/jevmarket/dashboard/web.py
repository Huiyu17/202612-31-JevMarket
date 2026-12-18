"""Loopback JSON API and the same-origin Insight workspace."""
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hmac
import json
import mimetypes
import os
from pathlib import Path
import sysconfig
from urllib.parse import parse_qs, urlsplit

from .personal import LIMIT, SYMBOL, change_watch, chart_delta, ensure_user, news_page, quotes, status
from .store import connect
from . import research
from ..providers import gemini
from ..providers.calendar import Calendar, CalendarUnavailable
from ..providers.alpaca_market import validate_asset, AssetValidationUnavailable
from ..providers.asset_directory import AssetDirectory


def serve(root, port, insight_dir=None, credential_path=None):
    credential_path = credential_path or os.environ.get("JEV_ALPACA_CREDENTIALS", "/etc/jevmarket/alpaca.env")
    public = insight_dir or Path(__file__).resolve().parents[3] / "frontend/public"
    if not public.is_dir() and not insight_dir:
        public = Path(sysconfig.get_path("data")) / "share/jevmarket/frontend"
    names = ("index.html","insight-app.js","live-ui.js","live-chart.js","insight.css","live.css","locale.js")
    assets = {name: (public/name).read_bytes() for name in names}
    stock_directory = AssetDirectory(credential_path)
    calendar = Calendar(credential_path)
    assistant = gemini.configured()
    ask_limit = int(os.getenv("JEV_ASK_DAILY_LIMIT", "50"))
    reader_limit = int(os.getenv("JEV_ASK_READER_LIMIT", "10"))
    # headline (default): send no provider article text to the model until the data licence allows it.
    news_text = os.getenv("JEV_ASK_NEWS_TEXT", "headline") == "full"
    database = root/"dashboard.sqlite"
    connect(database).close()
    gateway = os.environ.get("JEV_GATEWAY_SECRET")
    operators = set(os.environ.get("JEV_OPERATORS","").split(","))

    class Handler(BaseHTTPRequestHandler):
        def reply(self, code, body, mime="application/json"):
            if mime == "application/json":
                body = json.dumps(body,allow_nan=False,separators=(",",":")).encode()
            self.send_response(code)
            self.send_header("Content-Type",mime+"; charset=utf-8")
            self.send_header("Content-Length",str(len(body)))
            self.send_header("Cache-Control","no-store")
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("X-Frame-Options","DENY")
            self.end_headers()
            self.wfile.write(body)

        def analyze(self, db, user):
            if self.headers.get("X-Jev-Action") != "analyze":
                return self.reply(403, {"error":"forbidden"})
            if self.headers.get_content_type() != "application/json":
                return self.reply(415, {"error":"json_required"})
            size = int(self.headers.get("Content-Length", "0"))
            if size > 32768:
                return self.reply(413, {"error":"too_large"})
            if size <= 0 or self.headers.get("Transfer-Encoding"):
                raise ValueError("invalid")
            if assistant is None:
                return self.reply(503, {"error":"assistant_unavailable"})
            self.connection.settimeout(10)
            try:
                context = json.loads(self.rfile.read(size))
            except (RecursionError, TimeoutError):
                raise ValueError("invalid") from None
            sessions = ()
            if isinstance(context, dict) and isinstance(context.get("news"), dict):
                try:
                    sessions = calendar.read()
                except CalendarUnavailable:
                    pass  # Keep Ask AI available without inventing a reaction window.
            with db:
                db.execute("BEGIN")
                evidence = research.evidence(db, user, context, news_text=news_text, sessions=sessions)
            with db:
                db.execute("BEGIN IMMEDIATE")
                research.reserve(db, "ask", ask_limit, user, reader_limit)
            result = assistant.analyze(research.prompt_view(evidence, sessions=sessions))
            if evidence.get("reaction"):  # computed by code; the card shows these numbers, never model text
                result["reaction"] = evidence["reaction"]
            if evidence.get("news"):  # the signals the model was given, shown beside its answer
                news = evidence["news"]
                result["signals"] = {k: news.get(k) for k in
                                     ("publisher", "published_at", "url", "polarity", "confidence", "importance",
                                      "evidence_scope", "aggregator", "original_publisher", "source_verified")}
            return self.reply(200, result)

        def handle_route(self):
            reader = False
            if gateway:
                if not hmac.compare_digest(self.headers.get("X-Jev-Gateway","").encode(),gateway.encode()):
                    return self.reply(403,{"error":"forbidden"})
                reader = self.headers.get("X-Jev-Auth") == "iap"
                if reader:
                    from .iap import jwt, reader_identity
                    try:
                        user, display = reader_identity(self.headers.get("X-Goog-IAP-JWT-Assertion"),
                                                        os.environ.get("JEV_IAP_AUDIENCE"))
                    except jwt.PyJWKClientConnectionError:
                        return self.reply(503,{"error":"identity_service_unavailable"})
                    except (jwt.PyJWTError, ValueError):
                        return self.reply(401,{"error":"unauthorized"})
                else:
                    user = self.headers.get("X-Jev-User","")
                if not user:
                    return self.reply(401,{"error":"unauthorized"})
            else:
                if self.headers.get("Host","").split(":")[0] not in ("localhost","127.0.0.1"):
                    return self.reply(403,{"error":"forbidden"})
                user = "local"
            operator = not reader and user in operators
            url = urlsplit(self.path)
            path = url.path
            query = parse_qs(url.query)
            if path=="/control" and not operator:
                return self.reply(403,assets["index.html"],"text/html")
            if path=="/api/status" and not operator:
                return self.reply(403,{"error":"forbidden"})
            if self.command=="GET":
                if path in ("/","/insight/","/control"):
                    return self.reply(200,assets["index.html"],"text/html")
                name = path.removeprefix("/assets/")
                if path.startswith("/assets/") and name in assets:
                    return self.reply(200,assets[name],mimetypes.guess_type(name)[0])
                if path=="/api/snapshot":
                    return self.reply(410,{"error":"use_quotes_chart_news"})
            if self.command == "GET" and path == "/api/calendar":
                return self.reply(200, {"sessions":calendar.read()})
            with closing(connect(database)) as db:
                ensure_user(db,user)
                if self.command == "POST" and path == "/api/assistant/analyze":
                    return self.analyze(db, user)
                if self.command=="GET" and path=="/api/assets/search":
                    return self.reply(200,{"items":stock_directory.search(query.get("q",[""])[0])})
                if self.command in ("PUT","DELETE") and path.startswith("/api/watchlist/"):
                    if self.headers.get("X-Jev-Action")!="watchlist":
                        return self.reply(403,{"error":"forbidden"})
                    symbol = path.split("/")[-1]
                    if self.command == "PUT":
                        if not SYMBOL.fullmatch(symbol):
                            raise ValueError("invalid_symbol")
                        if not db.execute("SELECT 1 FROM watches WHERE user_id=? AND symbol=?", (user,symbol)).fetchone():
                            if db.execute("SELECT count(*) FROM watches WHERE user_id=?", (user,)).fetchone()[0] >= LIMIT:
                                raise ValueError("limit")
                            validate_asset(symbol, credential_path)
                    change_watch(db,user,symbol,self.command=="PUT")
                    return self.reply(200,{"ok":True})
                if self.command!="GET":
                    return self.reply(405,{"error":"method"})
                db.execute("BEGIN")
                if path=="/api/quotes":
                    body = dict(quotes=quotes(db,user),user=display if reader else user,operator=operator,limit=LIMIT)
                elif path=="/api/chart":
                    chart_format = query.get("format", ["close"])[0]
                    if chart_format not in ("close", "candles"):
                        raise ValueError("invalid")
                    body = chart_delta(db,user,query.get("symbol",[""])[0],query.get("range",["1D"])[0],
                                       int(query["after"][0]) if "after" in query else None, candles=chart_format == "candles")
                elif path=="/api/news":
                    after = int(query["after"][0]) if "after" in query else None
                    body = news_page(db,user,after)
                elif path=="/api/status":
                    body = status(db)
                else:
                    return self.reply(404,{"error":"missing"})
                self.reply(200,body)

        def do_GET(self):
            try:
                self.handle_route()
            except CalendarUnavailable:
                self.reply(503, {"error":"calendar_unavailable"})
            except research.LimitReached:
                self.reply(429, {"error":"daily_limit"})
            except gemini.Unavailable:
                self.reply(503, {"error":"assistant_unavailable"})
            except AssetValidationUnavailable:
                self.reply(503,{"error":"validation_unavailable"})
            except KeyError:
                self.reply(404,{"error":"missing"})
            except ValueError as exc:
                code = str(exc)
                self.reply(400,{"error": code if code in ("cursor","limit","invalid_symbol","range","invalid_query") else "invalid"})
            except (BrokenPipeError, ConnectionResetError):
                pass

        do_POST = do_GET
        do_PUT = do_GET
        do_DELETE = do_GET

    with ThreadingHTTPServer(("127.0.0.1",port),Handler) as server:
        server.serve_forever()
