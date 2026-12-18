"""Finalize closed event windows in the worker; reader requests only load stored results.

Missing values are persisted with their reasons. Late provider corrections require an explicit
operator backfill using --recompute; a page view never mutates the reaction snapshot.
"""
from datetime import datetime, timezone
import argparse
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from ..attribution_config import CONFIG
from .personal import CHART_COLUMNS, article_symbols, news_symbols, prior_close
from .store import connect, now

METRICS = ("r_5m", "r_30m", "r_session", "vol_ratio_30m")


def unavailable(reason, session=None, complete=False):
    return dict(timing=None, baseline=None, baseline_at=None, first_minute=None,
                session=session, session_complete=complete, range_30m_pct=None,
                **{name: None for name in METRICS},
                missing_reason={name: reason for name in (*METRICS, "baseline")})


def event_session(published, sessions):
    if published is None or not sessions:
        return None
    local_day = datetime.fromtimestamp(published, timezone.utc).astimezone(
        ZoneInfo(CONFIG["timezone"])).date().isoformat()
    if local_day < sessions[0]["date"]:
        return None
    return next((s for s in sessions if published < s["close"]), None)


def load_reaction(db, event_id, ticker, revision, published=None, sessions=(), as_of=None):
    row = db.execute("SELECT result FROM event_reactions WHERE event_id=? AND ticker=? "
                     "AND revision=? AND calc_version=?",
                     (event_id, ticker, revision, CONFIG["reaction_version"])).fetchone()
    if row:
        return json.loads(row[0])
    session = event_session(published, sessions)
    if published is None:
        return unavailable("publication_time_missing")
    if not session:
        return unavailable("calendar_unavailable_or_out_of_range")
    complete = (as_of or 0) >= session["close"]
    result = unavailable("pending_finalization" if complete else "session_not_closed", session["date"], complete)
    result["timing"] = "next_session" if published < session["open"] else "same_session"
    return result


def event_history(db, ticker, published, sessions):
    """Read the event's session plus prior scheduled volume sessions, independently of chart limits."""
    target = event_session(published, sessions)
    if not target:
        return {}, {}
    index = sessions.index(target)
    days = [s["date"] for s in sessions[max(0, index-CONFIG["volume_history_sessions"]):index+1]]
    marks = ",".join("?" for _ in days)
    rows = db.execute(f"SELECT {CHART_COLUMNS} FROM bars WHERE symbol=? AND session IN ({marks}) ORDER BY t",
                      (ticker, *days)).fetchall()
    bars = {int(datetime.fromisoformat(r[0]).timestamp()): list(r) for r in rows}
    # Use the common scheduled-session baseline, but never silently accept a stale last print.
    previous = sessions[index-1] if index else None
    exact_close = bars.get(previous["close"]-60) if previous else None
    base = prior_close(db, ticker, target["date"]) if exact_close else None
    return bars, {target["date"]: base}


def finalize_reactions(db, sessions, as_of=None, recompute=False):
    from .research import reaction, stamp
    sessions = sorted(sessions, key=lambda s: s["open"])
    with db:
        db.executemany("INSERT OR IGNORE INTO sessions VALUES(?)", [(s["date"],) for s in sessions])
    at = as_of or now()
    current = stamp(at)
    rows = db.execute("SELECT l.story,l.revision,j.payload FROM latest l JOIN jobs j "
                      "ON j.revision=l.revision ORDER BY j.updated,l.story").fetchall()
    written = 0
    for story, revision, payload in rows:
        article = json.loads(payload)
        provider = article.get("provider_object") or {}
        published = stamp(article.get("created_at") or provider.get("created_at"))
        session = event_session(published, sessions)
        if not session or current < session["close"] + CONFIG["close_settle_seconds"]:
            continue
        for ticker in news_symbols(article_symbols(payload)):
            if not db.execute("SELECT 1 FROM collection WHERE symbol=?", (ticker,)).fetchone():
                continue
            identity = (story, ticker, revision, CONFIG["reaction_version"])
            with db:
                db.execute("BEGIN IMMEDIATE")
                if not recompute and db.execute("SELECT 1 FROM event_reactions WHERE event_id=? AND ticker=? "
                                               "AND revision=? AND calc_version=?", identity).fetchone():
                    continue
                bars, baselines = event_history(db, ticker, published, sessions)
                result = reaction(bars, published, sessions, current, prior_closes=baselines)
                if result is None:
                    result = unavailable("event_session_bars_missing", session["date"], True)
                db.execute("INSERT OR REPLACE INTO event_reactions VALUES(?,?,?,?,?,?)",
                           (*identity, at, json.dumps(result, allow_nan=False)))
                written += 1
            if not recompute and written >= CONFIG["finalize_batch"]:
                return written
    return written


def finalize_pending(db, calendar):
    return finalize_reactions(db, calendar.read())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--credentials", required=True)
    parser.add_argument("--calendar-start", help="YYYY-MM-DD for a historical backfill")
    parser.add_argument("--calendar-end", help="YYYY-MM-DD; requires --calendar-start")
    parser.add_argument("--recompute", action="store_true", help="Explicitly replace closed snapshots after bar corrections")
    args = parser.parse_args()
    from ..providers.calendar import Calendar
    calendar = Calendar(args.credentials)
    if bool(args.calendar_start) != bool(args.calendar_end):
        parser.error("provide both calendar bounds")
    sessions = calendar.read_between(args.calendar_start, args.calendar_end) if args.calendar_start else calendar.read()
    db = connect(args.root / "dashboard.sqlite")
    try:
        print(json.dumps(dict(finalized=finalize_reactions(db, sessions, recompute=args.recompute))))
    finally:
        db.close()


if __name__ == "__main__":
    main()
