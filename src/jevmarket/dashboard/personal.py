"""Personal subscriptions, shared acquisition, and bounded dashboard reads."""
import json
import re
from datetime import datetime, timezone

from ..events import TICKERS
from ..providers.news_revision import clean_text

LIMIT = 20
SYMBOL = re.compile(r"[A-Z][A-Z0-9]{0,8}(?:[.\-][A-Z0-9]{1,3})?", re.ASCII)
SCHEMA = """
CREATE TABLE users(user_id TEXT PRIMARY KEY);
CREATE TABLE watches(user_id TEXT NOT NULL, symbol TEXT NOT NULL, PRIMARY KEY(user_id,symbol));
CREATE INDEX watched_symbol ON watches(symbol);
CREATE TABLE collection(symbol TEXT PRIMARY KEY, through TEXT, expected TEXT, attempted TEXT);
CREATE TABLE sessions(day TEXT PRIMARY KEY);
CREATE INDEX chart_session ON bars(symbol,session DESC,t DESC);
CREATE INDEX chart_version ON bars(symbol,seq DESC);
CREATE INDEX latest_bar ON bars(t DESC);
CREATE INDEX job_state ON jobs(status,updated);
CREATE TABLE feed(seq INTEGER PRIMARY KEY AUTOINCREMENT,story TEXT NOT NULL,revision TEXT NOT NULL,status TEXT NOT NULL);
CREATE TABLE latest(story TEXT PRIMARY KEY,revision TEXT NOT NULL,updated TEXT NOT NULL,seq INTEGER NOT NULL);
CREATE TABLE audience(symbol TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(symbol,seq));
CREATE TABLE signals(name TEXT PRIMARY KEY, at TEXT NOT NULL);
"""


ALPHABET = frozenset({"GOOG", "GOOGL"})


def news_symbols(symbols):
    """Expand company news only. Prices, memberships and provider tags stay instrument-specific."""
    result = set(symbols)
    if result & ALPHABET:
        result.update(ALPHABET)
    return sorted(result)


def project(db, revision):
    job = db.execute("SELECT * FROM jobs WHERE revision=?", (revision,)).fetchone()
    old = db.execute("SELECT * FROM latest WHERE story=?", (job["story"],)).fetchone()
    if old and (datetime.fromisoformat(old["updated"]), old["revision"]) > (datetime.fromisoformat(job["updated"]), revision):
        return
    seq = db.execute("INSERT INTO feed(story,revision,status) VALUES(?,?,?)",
                     (job["story"], revision, job["status"])).lastrowid
    symbols = set(article_symbols(job["payload"]))
    if old and old["revision"] != revision:
        prior = db.execute("SELECT payload FROM jobs WHERE revision=?", (old["revision"],)).fetchone()
        symbols.update(article_symbols(prior[0]))
    db.executemany("INSERT INTO audience VALUES(?,?)", [(s, seq) for s in symbols])
    db.execute("INSERT OR REPLACE INTO latest VALUES(?,?,?,?)",
               (job["story"], revision, job["updated"], seq))
    return seq


def article_symbols(payload):
    item = json.loads(payload)
    return item.get("symbols", item["watchlist_symbols"])


def subscribe(db, user, symbol):
    if not SYMBOL.fullmatch(symbol):
        raise ValueError("invalid_symbol")
    if db.execute("SELECT 1 FROM watches WHERE user_id=? AND symbol=?", (user,symbol)).fetchone():
        return
    if db.execute("SELECT count(*) FROM watches WHERE user_id=?", (user,)).fetchone()[0] >= LIMIT:
        raise ValueError("limit")
    db.execute("INSERT INTO watches VALUES(?,?)", (user,symbol))
    db.execute("INSERT OR IGNORE INTO collection(symbol) VALUES(?)", (symbol,))


def ensure_user(db, user):
    if db.execute("SELECT 1 FROM users WHERE user_id=?", (user,)).fetchone():
        return
    with db:
        if db.execute("INSERT OR IGNORE INTO users VALUES(?)", (user,)).rowcount:
            for s in TICKERS:
                subscribe(db,user,s)


def change_watch(db, user, symbol, add):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if add:
            subscribe(db,user,symbol)
        else:
            db.execute("DELETE FROM watches WHERE user_id=? AND symbol=?", (user,symbol))
            db.execute("DELETE FROM collection WHERE symbol=? AND NOT EXISTS "
                       "(SELECT 1 FROM watches WHERE symbol=?)", (symbol,symbol))


def quotes(db,user):
    rows = []
    for symbol,through,expected in db.execute("SELECT symbol,through,expected FROM watches JOIN collection "
                                               "USING(symbol) WHERE user_id=? ORDER BY symbol",(user,)):
        bar = db.execute("SELECT t,price,session FROM bars WHERE symbol=? ORDER BY t DESC LIMIT 1",(symbol,)).fetchone()
        prior = prior_close(db, symbol, bar["session"]) if bar else None
        version = db.execute("SELECT max(seq) FROM bars WHERE symbol=?",(symbol,)).fetchone()[0]
        loading = through is None or (expected and (not bar or bar["t"] < expected))
        rows.append(dict(symbol=symbol,price=bar["price"] if bar else None,
                         at=bar["t"] if bar else None, version=version,
                         state="loading" if loading else "ready" if bar else "empty",
                         change=(bar["price"]/prior-1)*100 if prior else None))
    return rows


def prior_close(db, symbol, session):
    """Same scheduled-session baseline for quotes and every candle's daily change."""
    row = db.execute("SELECT price FROM bars WHERE symbol=? AND session="
                     "(SELECT max(day) FROM sessions WHERE day<?) AND EXISTS "
                     "(SELECT 1 FROM sessions WHERE day=?) ORDER BY t DESC LIMIT 1",
                     (symbol, session, session)).fetchone()
    return row[0] if row else None


CHART_COLUMNS = "t,coalesce(open,price),coalesce(high,price),coalesce(low,price),price,volume,session"


def chart(db,user,symbol,span):
    if span not in ("1D","5D"):
        raise ValueError("range")
    if not db.execute("SELECT 1 FROM watches WHERE user_id=? AND symbol=?", (user,symbol)).fetchone():
        raise KeyError("symbol")
    return [list(r) for r in db.execute(f"SELECT {CHART_COLUMNS} FROM bars WHERE symbol=? AND session IN "
        "(SELECT DISTINCT session FROM bars WHERE symbol=? ORDER BY session DESC LIMIT ?) ORDER BY t",
        (symbol,symbol,int(span[0])))]


def chart_delta(db, user, symbol, span, after=None, *, candles=True):
    # Always send baselines, including when only a prior session was corrected.
    if span not in ("1D", "5D"):
        raise ValueError("range")
    if not db.execute("SELECT 1 FROM watches WHERE user_id=? AND symbol=?", (user,symbol)).fetchone():
        raise KeyError("symbol")
    version = db.execute("SELECT max(seq) FROM bars WHERE symbol=?", (symbol,)).fetchone()[0]
    sessions = [r[0] for r in db.execute("SELECT DISTINCT session FROM bars WHERE symbol=? ORDER BY session DESC LIMIT ?", (symbol,int(span[0])))]
    reset = after is None or after < 0 or version is None or after > version
    columns = CHART_COLUMNS if candles else "t,price,session"
    rows = [list(r) for r in db.execute(f"""SELECT {columns} FROM bars WHERE symbol=?
        AND session IN (SELECT DISTINCT session FROM bars WHERE symbol=? ORDER BY session DESC LIMIT ?)
        AND (? OR seq>?) ORDER BY t""", (symbol,symbol,int(span[0]),reset,after))]
    result = dict(rows=rows, version=version, sessions=sessions, reset=reset)
    if candles:
        result["prior_closes"] = {day: prior_close(db, symbol, day) for day in sessions}
    return result


def news_page(db,user,after):
    high = db.execute("SELECT coalesce(max(seq),0) FROM feed").fetchone()[0]
    if after is not None and not 0 <= after <= high:
        raise ValueError("cursor")
    watch = {r[0] for r in db.execute("SELECT symbol FROM watches WHERE user_id=?", (user,))}
    # Expand the lookup so pre-upgrade audience rows and retractions also match.
    sources = json.dumps(news_symbols(watch))
    common = """ FROM json_each(?) w JOIN audience a ON a.symbol=w.value
        JOIN feed f ON f.seq=a.seq JOIN jobs j ON j.revision=f.revision
        LEFT JOIN importance i ON i.revision=f.revision AND i.published_seq<=f.seq """
    if after is None:
        sql = """SELECT DISTINCT f.*,j.payload,j.probability,j.updated,i.score,i.summary,i.model""" + common + """
            JOIN latest l ON l.seq=f.seq WHERE w.value IN (
                SELECT value FROM json_each(coalesce(json_extract(j.payload,'$.symbols'),
                                                     json_extract(j.payload,'$.watchlist_symbols'))))
            ORDER BY julianday(j.updated) DESC,f.seq DESC LIMIT 250"""
        rows = db.execute(sql, (sources,)).fetchall()
    else:
        sql = """SELECT DISTINCT f.*,j.payload,j.probability,j.updated,i.score,i.summary,i.model""" + common + """
            WHERE f.seq>? ORDER BY f.seq LIMIT 101"""
        rows = db.execute(sql, (sources, after)).fetchall()
    more = after is not None and len(rows)>100
    if more:
        rows = rows[:100]
    items = []
    for r in rows:
        payload = json.loads(r["payload"])
        symbols = sorted(watch.intersection(news_symbols(article_symbols(r["payload"]))))
        if not symbols:
            items.append(dict(story=r["story"],seq=r["seq"],symbols=[]))
            continue
        provider = payload.get("provider_object")
        provider = provider if isinstance(provider, dict) else {}
        headline, summary = payload["headline"], payload["summary"]
        state = r["status"]
        # Earlier normalization could buffer the entire input. Preserve the original
        # job for audit and never attach its score to text Jev did not receive.
        if not headline and not summary:
            state = "review"
            headline, summary = (clean_text(provider[k]) if isinstance(provider.get(k), str) else ""
                                 for k in ("headline", "summary"))
            if not headline and not summary:
                # Retract an unreadable revision from clients that have an older one.
                items.append(dict(story=r["story"], seq=r["seq"], symbols=[]))
                continue
        p = r["probability"] if state=="done" else None
        publisher = payload.get("publisher") or provider.get("source")
        url = payload.get("url") or provider.get("url")
        from ..providers.source_provenance import source_provenance
        items.append(dict(story=r["story"], revision=r["revision"], seq=r["seq"], symbols=symbols,
                          title=headline or summary, summary=summary, at=r["updated"],
                          publisher=publisher.strip() if isinstance(publisher, str) and publisher.strip() else None,
                          published_at=payload.get("created_at") or provider.get("created_at"),
                          importance_score=r["score"] if state=="done" else None,
                          importance_model=r["model"] if state=="done" and r["score"] is not None else None,
                          llm_summary=r["summary"] if state=="done" else None,
                          status=state, polarity=None if p is None else "positive" if p>=.5 else "negative",
                          confidence=None if p is None else max(p,1-p),
                          **source_provenance(publisher, url)))
    if after is None:
        items = [i for i in items if i["symbols"]]
        items.sort(key=lambda i: (datetime.fromisoformat(i["at"]),i["seq"]),reverse=True)
    return dict(items=items,cursor=rows[-1]["seq"] if more else high,more=more)


def status(db):
    current = datetime.now(timezone.utc)
    def age(stamp):
        return max(0,int((current-datetime.fromisoformat(stamp)).total_seconds())) if stamp else None
    signals = dict(db.execute("SELECT name,at FROM signals"))
    oldest = db.execute("SELECT min(coalesce(json_extract(payload,'$.received_at'),updated)) "
                        "FROM jobs WHERE status IN ('pending','processing')").fetchone()[0]
    bar = db.execute("SELECT max(t) FROM bars").fetchone()[0]
    return dict(services={r["service"]:dict(r) for r in db.execute("SELECT * FROM health")},
                workers={s:age(signals.get(s)) for s in ("market","news")},
                bar_age=None if bar is None else max(0,age(bar)-60),pending_age=age(oldest),
                jev_age=age(signals.get("jev_result")),queue=dict(db.execute("SELECT status,count(*) FROM jobs GROUP BY status")))
