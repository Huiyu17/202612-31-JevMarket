"""Read models shared by the Spark sink, news worker and read-only web UI."""
from contextlib import contextmanager
from datetime import datetime, timezone
import sqlite3
import time

SERVICES = ("Alpaca market", "Alpaca news", "Jev", "Spark")


def connect(path):
    db = sqlite3.connect(path, timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    # Additive tables also work on existing v3 databases and leave the candle rollback intact.
    db.execute("""CREATE TABLE IF NOT EXISTS importance(
        revision TEXT PRIMARY KEY, model TEXT NOT NULL, attempted TEXT NOT NULL, tries INTEGER NOT NULL,
        score INTEGER CHECK(score BETWEEN 0 AND 100), summary TEXT, published_seq INTEGER)""")
    db.execute("""CREATE TABLE IF NOT EXISTS gemini_usage(
        day TEXT, purpose TEXT, reader TEXT, count INTEGER NOT NULL, PRIMARY KEY(day,purpose,reader))""")
    db.execute("""CREATE TABLE IF NOT EXISTS event_reactions(
        event_id TEXT NOT NULL, ticker TEXT NOT NULL, revision TEXT NOT NULL,
        calc_version TEXT NOT NULL, computed_at TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(event_id,ticker,revision,calc_version))""")
    if db.execute("PRAGMA user_version").fetchone()[0] == 3:
        return db
    from .personal import SCHEMA, project
    db.executescript("""
        CREATE TABLE IF NOT EXISTS bars(symbol TEXT, session TEXT, t TEXT, price REAL,
          seq INTEGER, PRIMARY KEY(symbol,t));
        CREATE TABLE IF NOT EXISTS jobs(revision TEXT PRIMARY KEY, story TEXT, updated TEXT,
          payload TEXT, status TEXT, probability REAL);
        CREATE INDEX IF NOT EXISTS jobs_story ON jobs(story,updated);
        CREATE TABLE IF NOT EXISTS health(service TEXT PRIMARY KEY, ok INTEGER, at TEXT,
          latency_ms INTEGER, detail TEXT);
        CREATE TABLE IF NOT EXISTS cursor(name TEXT PRIMARY KEY, value TEXT);
    """)
    with db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("PRAGMA user_version").fetchone()[0] == 0:
            for statement in SCHEMA.split(";"):
                if statement.strip():
                    db.execute(statement)
            for revision, in db.execute("SELECT revision FROM jobs ORDER BY updated,revision"):
                project(db, revision)
        db.execute("CREATE TABLE IF NOT EXISTS attempts(day TEXT PRIMARY KEY, count INTEGER NOT NULL)")
        columns = {r[1] for r in db.execute("PRAGMA table_info(bars)")}
        for name, kind in (("open", "REAL"), ("high", "REAL"), ("low", "REAL"), ("volume", "INTEGER")):
            if name not in columns:
                db.execute(f'ALTER TABLE bars ADD COLUMN "{name}" {kind}')
        db.execute("UPDATE bars SET open=coalesce(open,price), high=coalesce(high,price), low=coalesce(low,price)")
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='rollback_candles'").fetchone():
            # A v2 writer may have corrected a minute while rolled back.
            db.execute("""UPDATE bars SET open=c.open, high=c.high, low=c.low, volume=c.volume
                          FROM rollback_candles c WHERE c.symbol=bars.symbol AND c.t=bars.t AND c.seq=bars.seq""")
            db.execute("DROP TABLE rollback_candles")
        db.execute("PRAGMA user_version=3")
    return db


def signal(db, name):
    db.execute("INSERT OR REPLACE INTO signals VALUES(?,?)", (name,now()))


def now():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


@contextmanager
def observe(db, service):
    started = time.monotonic()
    try:
        yield
    except Exception as exc:
        record(db, service, False, started, getattr(exc, "code", type(exc).__name__))
        raise
    else:
        record(db, service, True, started, "Completed")


def record(db, service, ok, started, detail):
    with db:
        db.execute("INSERT OR REPLACE INTO health VALUES(?,?,?,?,?)",
                   (service, ok, now(), round((time.monotonic()-started)*1000), str(detail)))
