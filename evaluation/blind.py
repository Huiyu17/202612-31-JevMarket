"""Select the same provider text fields used by the classifier."""
from pathlib import Path
import json,random,sys
def prepare(corpus):
    articles=[a for a in map(json.loads,Path(corpus).open()) if 'AAPL' in a['watchlist_symbols']]
    articles.sort(key=lambda a:a['native_id'])
    assert len(articles)==len({r['native_id'] for r in articles})==54
    random.Random(6893).shuffle(articles)
    for i,a in enumerate(articles,1):
        yield a,dict(key=f'R{i:02d}',symbols=a['symbols'],headline=a['headline'][:1200],summary=a['summary'][:5000])
if __name__=='__main__':
    for _,row in prepare(sys.argv[1]):
        print(json.dumps(row,ensure_ascii=False))
