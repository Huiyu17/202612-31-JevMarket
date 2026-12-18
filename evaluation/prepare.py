"""Run from JevMarket with Python 3.12. Only derived numerical data leave this process."""
from pathlib import Path
from datetime import datetime
from collections import defaultdict
import hashlib, json, sys
base = Path(sys.argv[1])
def epoch(x):
    return int(datetime.fromisoformat(x).timestamp())
by_day = defaultdict(lambda:defaultdict(list))
for f in sorted((base/'full-sessions-20261005-09/days').glob('*/history.jsonl')):
    for n in map(json.loads,f.open()):
        b,t = n['bar'],epoch(n['bar_start'])
        by_day[f.parent.name][n['symbol']].append(dict(
            time=t,endTime=t+60,session=f.parent.name,volume=b['volume'],
            **{k:float(b[k]) for k in ('open','high','low','close')}))
days=sorted(by_day)
if days[-5:] != [f"2026-10-{i:02d}" for i in range(5, 10)]:
    raise SystemExit("Expected the five October 5-9, 2026 sessions. Check the archive path.")
for d in days:
    for rows in by_day[d].values():
        rows.sort(key=lambda r:r['time'])
calendar=[dict(date=d,open=epoch(d+'T13:30Z'),close=epoch(d+'T20:00Z')) for d in days[-5:]]
charts={k:[b for d in days[-5:] for b in by_day[d][k]] for k in by_day[days[-1]]}
if hashlib.sha256(json.dumps(charts,sort_keys=True).encode()).hexdigest() != "5e4611bb33d785dc3de02d680d44e7526b7c7eae1fac915671be197f3470a546":
    raise SystemExit("Bar values differ from the paper archive.")
sources=list(base.glob('news-week-*/corpus.jsonl'))
if len(sources) != 1:
    raise SystemExit("Expected one matching news corpus.")
reports=list(map(json.loads,sources[0].open()))
revisions="".join(sorted(r["revision_id"] for r in reports))
if hashlib.sha256(revisions.encode()).hexdigest() != "b7006e59f8f02d19566504e75e2066fb031280ca696f727b1774be7672e4635e":
    raise SystemExit("News revisions differ from the paper archive. Do not reuse the frozen scores.")
news=[dict(symbols=a['watchlist_symbols'],published_at=epoch(a['created_at'])) for a in reports]
scores=json.loads(Path(__file__).with_name('apple-scores.json').read_text())
apple=[]
for a in reports:
    if 'AAPL' in a['watchlist_symbols']:
        p,score=scores[a['native_id']]
        apple.append(dict(id=a['native_id'],symbols=['AAPL'],published_at=epoch(a['created_at']),
                          status='done',polarity='positive' if p>=.5 else 'negative',confidence=max(p,1-p),
                          importance_score=score,importance_model='jev-1.14.0'))
assert len(news)==221 and len(apple)==54
print(json.dumps(dict(charts=charts,calendar=calendar,news=news,apple=apple)))
