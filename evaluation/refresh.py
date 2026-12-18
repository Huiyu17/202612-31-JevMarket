"""Exercise the deployed revision's SQLite read paths. No provider calls or credentials."""
from pathlib import Path
import json,sys,statistics,tempfile
from datetime import datetime,timezone
from jevmarket.dashboard.store import connect
from jevmarket.dashboard.personal import chart_delta,ensure_user,news_page,project
archive=Path(sys.argv[1])
data=json.load(open(sys.argv[2]))
def wire(body):
    return len(json.dumps(body,allow_nan=False,separators=(',',':')).encode())
def iso(t):
    return datetime.fromtimestamp(t,timezone.utc).isoformat().replace('+00:00','Z')
def insert(db,rows,seq):
    with db:
        for r in rows:
            seq+=1
            db.execute('INSERT OR REPLACE INTO bars(symbol,session,t,price,seq,open,high,low,volume) VALUES(?,?,?,?,?,?,?,?,?)',
                       ('AAPL',r['session'],iso(r['time']),r['close'],seq,r['open'],r['high'],r['low'],r['volume']))
    return seq
with tempfile.TemporaryDirectory() as path:
    db=connect(Path(path)/'reader.sqlite')
    ensure_user(db,'one')
    bars=data['charts']['AAPL']
    with db:
        db.executemany('INSERT INTO sessions VALUES(?)',[(r['date'],) for r in data['calendar']])
    seq=insert(db,bars[:-390],0)
    prev=chart_delta(db,'one','AAPL','5D')
    client={r[0]:r for r in prev['rows']}
    sizes=[]
    for i in range(len(bars)-390,len(bars)):
        # Match the market worker: ten elapsed minutes of overlap before the prior boundary.
        batch=[r for r in bars[i-10:i+1] if bars[i]['time']-r['time']<=600]
        seq=insert(db,batch,seq)
        full=chart_delta(db,'one','AAPL','5D')
        part=chart_delta(db,'one','AAPL','5D',prev['version'])
        client.update({r[0]:r for r in part['rows']})
        assert sorted(client.values())==full['rows'] and len(part['rows'])==len(batch)
        assert all(part[k]==full[k] for k in ('prior_closes','version','sessions'))
        sizes.append((wire(full),wire(part)))
        prev=part
    a,b=map(sum,zip(*sizes))
    print('Chart refreshes',len(sizes),'full bytes',a,'incremental bytes',b,'reduction',1-b/a)
    print('Idle chart',wire(full),wire(chart_delta(db,'one','AAPL','5D',full['version'])))
    # Replay all five symbols as pending jobs. Test the effect of repeat, overlapping pulls.
    reports=sorted(map(json.loads,next(archive.glob('news-week-*/corpus.jsonl')).open()),key=lambda a:a['updated_at'])
    def load(rows):
        with db:
            for r in rows:
                if db.execute("INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,'pending',NULL)",
                    (r['revision_id'],r['event_id'],r['updated_at'],json.dumps(r))).rowcount:
                    project(db,r['revision_id'])
    load(reports)
    snap=news_page(db,'one',None)
    load(reports)
    after=news_page(db,'one',snap['cursor'])
    assert len(snap['items'])==221 and not after['items'] and after['cursor']==snap['cursor']
    print('Repeated news',len(snap['items']),len(after['items']),wire(snap),wire(after))
    db.close()
