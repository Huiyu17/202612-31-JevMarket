"""Reader-scoped Ask AI evidence and Gemini budget."""
from datetime import datetime, timezone
from statistics import median
from zoneinfo import ZoneInfo
import json
import math

from .personal import article_symbols, chart_delta, news_page, news_symbols, quotes
from .store import now
from ..attribution_config import CONFIG


class LimitReached(Exception):
    pass


def reserve(db, purpose, limit, reader="", reader_limit=None):
    """Reserve before HTTP. The caller holds BEGIN IMMEDIATE, including across processes."""
    day = now()[:10]
    total, own = db.execute("""SELECT coalesce(sum(count),0), coalesce(sum(CASE WHEN reader=? THEN count END),0)
        FROM gemini_usage WHERE day=? AND purpose=?""", (reader, day, purpose)).fetchone()
    if total >= limit or (reader_limit is not None and own >= reader_limit):
        raise LimitReached()
    db.execute("""INSERT INTO gemini_usage VALUES(?,?,?,1)
        ON CONFLICT(day,purpose,reader) DO UPDATE SET count=count+1""", (day, purpose, reader))


def epoch(value):
    if type(value) not in (float, int) or not 0 <= value < 10**11 or not math.isfinite(value):
        raise ValueError("invalid")
    return value


def candle(rows):
    if not rows:
        return None
    return dict(start=rows[0][0], lastMinute=rows[-1][0], open=rows[0][1], high=max(r[2] for r in rows),
                low=min(r[3] for r in rows), close=rows[-1][4], minutes=len(rows),
                volume=sum(r[5] for r in rows) if all(r[5] is not None for r in rows) else None)


MODES = ("event", "chat")
HISTORY_TURNS = CONFIG["history_messages"]
HISTORY_CHARS = CONFIG["history_chars"]
CONCURRENT_SECONDS = CONFIG["concurrent_before_seconds"]
FLAT_PCT = CONFIG["min_abs_return_pct"]
UNCLEAR_CONFIDENCE = CONFIG["min_sentiment_confidence"]


def stamp(value):
    """ISO time to epoch seconds; None for missing or unreadable values."""
    if not isinstance(value, str) or not value:
        return None
    try:
        instant = datetime.fromisoformat(value)
        return instant.timestamp() if instant.tzinfo else None
    except ValueError:
        return None


def pct(price, base):
    return round((price / base - 1) * 100, 2) if price is not None and base else None


def sentiment(probability, status="done"):
    """Same projection as the news feed: probability of positive -> polarity and confidence."""
    if status != "done" or probability is None:
        return None, None
    return ("positive" if probability >= .5 else "negative"), round(max(probability, 1 - probability), 3)


def reaction(bars, published, sessions, as_of, prior_closes=None):
    """Measure full post-publication minutes from the scheduled start, never a later print.

    Each chart row is [minute start, open, high, low, close, volume, session].
    A close is observable only at the end of its minute. Use the exchange calendar
    to distinguish an overnight wait from a missing intraday or opening bar.
    """
    if not sessions or published < sessions[0]["open"] or published > as_of:
        return None
    index = next((i for i, s in enumerate(sessions) if published < s["close"]), None)
    if index is None:
        return None
    session = sessions[index]
    opening, closing = session["open"], session["close"]
    start = max(opening, math.ceil(published / 60) * 60)
    observed = {t: row for t, row in bars.items() if t + 60 <= as_of}
    same = {t: row for t, row in observed.items()
            if opening <= t < closing and row[6] == session["date"] and t + 60 > published}
    if not same:
        return None

    # Require the actual preceding close. A gap cannot turn a stale price into a baseline.
    base_end = int(published // 60) * 60
    if base_end <= opening:
        base_end = sessions[index - 1]["close"] if index else None
    prior = observed.get(base_end - 60) if base_end is not None else None
    base = prior[4] if prior else None
    if base_end is not None and published <= opening and prior_closes is not None:
        base = prior_closes.get(session["date"])

    def window(minutes):
        end = start + minutes * 60
        if end > min(closing, as_of):
            return []
        times = range(start, end, 60)
        return [same[t] for t in times] if all(t in same for t in times) else []

    five, thirty = (window(m) for m in CONFIG["reaction_minutes"])
    # Same clock-time window in previous scheduled sessions, rather than a median
    # of arbitrary minutes. Missing IEX minutes are not manufactured as zero volume.
    volumes = []
    offset = start-opening
    for earlier in sessions[max(0, index-CONFIG["volume_history_sessions"]):index]:
        times = list(range(earlier["open"]+offset, earlier["open"]+offset+30*60, 60))
        if times[-1]+60 <= earlier["close"] and all(t in observed and observed[t][5] is not None for t in times):
            volumes.append(sum(observed[t][5] for t in times))
    ratio = spread = None
    if thirty:
        typical = median(volumes) if volumes else None
        if typical and all(r[5] is not None for r in thirty):
            ratio = round(sum(r[5] for r in thirty) / typical, 1)
        spread = pct(max(r[2] for r in thirty), min(r[3] for r in thirty))
    closed = as_of >= closing
    last = same.get(closing - 60) if closed else same[max(same)]
    result = dict(
        timing="next_session" if published < opening else "same_session",
        baseline=base, baseline_at=datetime.fromtimestamp(base_end, timezone.utc).isoformat() if prior else None,
        first_minute=datetime.fromtimestamp(start, timezone.utc).isoformat() if start < closing else None,
        session=session["date"], r_5m=pct(five[-1][4], base) if five else None,
        r_30m=pct(thirty[-1][4], base) if thirty else None,
        r_session=pct(last[4], base) if last else None, session_complete=closed,
        range_30m_pct=spread, vol_ratio_30m=ratio)
    result["missing_reason"] = {
        "baseline": None if base is not None else "previous_close_missing",
        "r_5m": None if result["r_5m"] is not None else "previous_close_missing" if base is None else "incomplete_window_or_missing_minutes",
        "r_30m": None if result["r_30m"] is not None else "previous_close_missing" if base is None else "incomplete_window_or_missing_minutes",
        "r_session": None if result["r_session"] is not None else "previous_close_missing" if base is None else "session_close_missing",
        "vol_ratio_30m": None if ratio is not None else "volume_history_or_window_missing",
    }
    return result


def consistency(polarity, confidence, move):
    """Code decides direction agreement; the model only explains it."""
    from .attribution_rules import consistency as decide
    return decide(polarity, confidence, move)


def history(value, event_id=None, ticker=None):
    """Earlier turns are untrusted text: bounded, role-checked, never instructions."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > HISTORY_TURNS:
        raise ValueError("invalid")
    turns, total = [], 0
    for turn in value:
        if not isinstance(turn, dict) or turn.get("role") not in ("user", "assistant"):
            raise ValueError("invalid")
        text = turn.get("text")
        if not isinstance(text, str) or not text.strip():
            raise ValueError("invalid")
        total += len(text)
        # Records without identity predate event isolation. Never infer their scope.
        if (event_id is not None and turn.get("event_id") == event_id
                and turn.get("ticker") == ticker):
            turns.append(dict(role=turn["role"], text=text.strip()[:CONFIG["turn_chars"]],
                              event_id=event_id, ticker=ticker))
    if total > HISTORY_CHARS:
        raise ValueError("invalid")
    return turns


NEW_YORK = ZoneInfo("America/New_York")
TIME_KEYS = {"asOf", "at", "published_at", "start", "lastMinute", "baseline_at", "first_minute"}


def new_york(value, phase=False, sessions=()):
    """UTC ISO -> '2026-12-08 06:31 EST', so the model never converts time zones itself.

    Use scheduled hours for publication times when the calendar covers the date."""
    when = stamp(value)
    if when is None:
        return value
    local = datetime.fromtimestamp(when, NEW_YORK)
    text = local.strftime("%Y-%m-%d %H:%M %Z")
    if not phase:
        return text
    minutes = local.hour * 60 + local.minute
    day = local.date().isoformat()
    covered = sessions and sessions[0]["date"] <= day <= sessions[-1]["date"]
    session = next((s for s in sessions if s["date"] == day), None)
    if local.weekday() >= 5:
        label = "weekend"
    elif covered and not session:
        label = "market closed"
    elif session and session["open"] <= when < session["close"]:
        label = "regular session"
    elif session and session["close"] <= when and minutes < 1200:
        label = "after-hours"
    elif 240 <= minutes < 570:
        label = "pre-market"
    elif 570 <= minutes < 960:
        label = "regular session"
    elif 960 <= minutes < 1200:
        label = "after-hours"
    else:
        label = "overnight"
    return f"{text} ({label})"


def prompt_view(value, key=None, sessions=()):
    """What the model sees: New York times and no absolute IEX volume (only the relative ratio)."""
    if isinstance(value, dict):
        return {k: prompt_view(v, k, sessions) for k, v in value.items() if k != "volume"}
    if isinstance(value, list):
        return [prompt_view(v, sessions=sessions) for v in value]
    if key in TIME_KEYS and isinstance(value, str):
        return new_york(value, phase=key == "published_at", sessions=sessions)
    return value


def evidence(db, user, context, news_text=True, sessions=()):
    """Use browser selections as pointers only. Rebuild prices and article text on the server.

    news_text=False keeps provider article bodies and model summaries of them out of the evidence:
    the model gets the headline, publisher, time, link and the platform's own scores instead.
    """
    if not isinstance(context, dict):
        raise ValueError("invalid")
    symbol, question = context.get("ticker"), context.get("question")
    if not isinstance(symbol, str) or not isinstance(question, str) or not 0 < len(question.strip()) <= 1500:
        raise ValueError("invalid")
    selected = context.get("news")
    event_id = context.get("event_id")
    if selected is not None:
        if not isinstance(selected, dict):
            raise ValueError("invalid")
        selected_id = selected.get("id")
        if not isinstance(selected_id, str) or not selected_id or event_id not in (None, selected_id):
            raise ValueError("invalid")
        event_id = selected_id
    elif event_id is not None:
        raise ValueError("invalid")
    mode = context.get("mode", "event" if selected is not None else "chat")
    if mode not in MODES or (mode == "event" and selected is None):
        raise ValueError("invalid")
    window = context.get("visibleWindow")
    start, end = 0, 10**11
    if window is not None:
        if not isinstance(window, dict):
            raise ValueError("invalid")
        start, end = epoch(window.get("from")), epoch(window.get("to"))
        if end < start:
            raise ValueError("invalid")
    turns = history(context.get("history"), event_id, symbol)
    data = chart_delta(db, user, symbol, "5D")
    bars = {int(datetime.fromisoformat(r[0]).timestamp()): r for r in data["rows"]}
    ordered = sorted(bars.items())
    visible = [r for t, r in ordered if start <= t <= end]
    result = dict(mode=mode, event_id=event_id, ticker=symbol, question=question.strip(), asOf=now(), visible=candle(visible),
                  latest=next(q for q in quotes(db,user) if q["symbol"] == symbol))
    if visible and len(visible) > 1:
        result["visibleChangePct"] = pct(visible[-1][4], visible[0][1])
    if turns:
        result["history"] = turns
    feed = [item for item in news_page(db, user, None)["items"] if symbol in item["symbols"]]
    if selected is not None:
        if not isinstance(selected, dict):
            raise ValueError("invalid")
        row = db.execute("""SELECT j.payload,i.summary,i.score,j.status,j.probability FROM latest l
                          JOIN jobs j ON j.revision=l.revision
                          LEFT JOIN importance i ON i.revision=j.revision WHERE l.story=? AND l.revision=?""",
                         (str(selected.get("id")), str(selected.get("revision")))).fetchone()
        if not row or symbol not in news_symbols(article_symbols(row[0])):
            raise KeyError("missing")
        article = json.loads(row[0])
        polarity, confidence = sentiment(row[4], row[3])
        provider = article.get("provider_object") if isinstance(article.get("provider_object"), dict) else {}
        published_at = article.get("created_at") or provider.get("created_at")
        url = article.get("url") or provider.get("url")
        result["news"] = dict(event_id=event_id, ticker=symbol, revision=str(selected["revision"]),
                              title=article["headline"][:1200],
                              publisher=article.get("publisher") or provider.get("source"),
                              url=url if isinstance(url, str) and url.startswith("https://") else None,
                              published_at=published_at, polarity=polarity, confidence=confidence,
                              importance=row[2] if row[3] == "done" else None)
        from ..providers.source_provenance import source_provenance
        result["news"].update(source_provenance(result["news"]["publisher"], result["news"]["url"]))
        if news_text:
            result["news"].update(summary=article["summary"][:5000])
            if CONFIG["inject_legacy_ai_summaries"]:
                result["news"]["llm_summary"] = row[1]
        result["news"]["evidence_scope"] = "source_summary" if news_text and article["summary"].strip() else "headline"
        ref = selected.get("aligned_at")
        if ref is not None and epoch(ref) in bars:
            group = [bars[ref]]
            for t in range(int(ref)+60, (int(ref)//300+1)*300, 60):
                if t not in bars:
                    break
                group.append(bars[t])
            result["selectedCandle"] = candle(group)
            result["previousSessionClose"] = data["prior_closes"].get(bars[ref][6])
        published = stamp(published_at)
        from .reactions import load_reaction
        result["reaction"] = load_reaction(db, event_id, symbol, str(selected["revision"]),
                                          published, sessions, stamp(result["asOf"]))
        if published is not None:
            from .reactions import event_session
            target_session = event_session(published, sessions)
            window_end = target_session["close"] if target_session else published
            concurrent = []
            for item in feed:
                when = stamp(item.get("published_at"))
                if item["story"] == str(selected.get("id")) or when is None:
                    continue
                if published - CONCURRENT_SECONDS <= when <= window_end:
                    concurrent.append(dict(title=item["title"][:350], published_at=item["published_at"],
                                           polarity=item["polarity"], confidence=item["confidence"],
                                           importance=item["importance_score"]))
                if len(concurrent) == CONFIG["max_concurrent_news"]:
                    break
            result["concurrentNews"] = concurrent
        from .attribution_rules import compute_attribution
        result["rules"] = compute_attribution(result.get("reaction"), polarity, confidence,
                                                result.get("concurrentNews", []), result["news"]["evidence_scope"])
        result["consistencyHint"] = result["rules"]["consistency_label"]
    else:
        headlines = []
        for item in feed:
            when = stamp(item.get("published_at"))
            if when is None:
                continue
            if start <= when <= end:
                headlines.append(dict(title=item["title"][:350], published_at=item["published_at"],
                                      polarity=item["polarity"], importance=item["importance_score"]))
            if len(headlines) == 8:
                break
        result["recentHeadlines"] = headlines
    return result
