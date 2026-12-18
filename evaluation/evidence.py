"""Inspect the pre-generation evidence for all 54 AAPL revisions."""
from pathlib import Path
import json,sys,collections,tempfile
from datetime import datetime,timezone
from unittest.mock import patch
from jevmarket.dashboard.store import connect
from jevmarket.dashboard.personal import ensure_user,project
from jevmarket.dashboard import research
from jevmarket.providers.gemini import strength_ceiling
from jevmarket.events import iso
source=Path(sys.argv[1])
data=json.load(open(sys.argv[2]))
scores=json.load(open(Path(__file__).with_name('apple-scores.json')))
calendar=data['calendar']
asof=iso(datetime.fromtimestamp(calendar[-1]['close'],timezone.utc))
with tempfile.TemporaryDirectory() as tmp:
    db=connect(Path(tmp)/'source.sqlite')
    ensure_user(db,'one')
    articles={}
    with db:
        db.executemany('INSERT INTO sessions VALUES(?)',[(d['date'],) for d in calendar])
        for i,b in enumerate(data['charts']['AAPL']):
            t=iso(datetime.fromtimestamp(b['time'],timezone.utc))
            db.execute('INSERT INTO bars VALUES(?,?,?,?,?,?,?,?,?)',('AAPL',b['session'],t,b['close'],i,b['open'],b['high'],b['low'],b['volume']))
        for r in map(json.loads,next(source.glob('news-week-*/corpus.jsonl')).open()):
            if r['native_id'] not in scores: continue
            p,score=scores[r['native_id']]
            db.execute("INSERT INTO jobs VALUES(?,?,?,?,'done',?)",(r['revision_id'],r['event_id'],r['updated_at'],json.dumps(r),p))
            seq=project(db,r['revision_id'])
            db.execute("INSERT INTO importance VALUES(?, 'jev-1.14.0',?,1,?,NULL,?)",(r['revision_id'],asof,score,seq))
            articles[r['native_id']]=dict(id=r['event_id'],revision=r['revision_id'])
    assert len(articles)==54
    for summaries in (False,True):
        counts=collections.Counter()
        with patch.object(research,'now',return_value=asof):
            for aid,story in articles.items():
                e=research.evidence(db,'one',dict(ticker='AAPL',news=story,question='Assess this report'),news_text=summaries,sessions=calendar)
                result=research.prompt_view(e,sessions=calendar)
                counts[(result['consistencyHint'],strength_ceiling(result))]+=1
                if aid=='62269865':
                    print('Article',aid,result['reaction'],len(result['concurrentNews']),'other headlines',result['consistencyHint'],strength_ceiling(result))
        print('Allow summary',summaries,counts)
    db.close()
