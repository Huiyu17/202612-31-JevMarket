"""Reproduce Jev vs. GPT-6.3 Astra from the frozen label files. Python 3.10+."""
import csv,json,statistics
from pathlib import Path
from collections import Counter
root=Path(__file__).resolve().parent
SENTIMENT=['positive','negative','unclear']
IMPORTANCE=['high','other']
def tone(p):
    return 'unclear' if max(p,1-p)<.55 else 'positive' if p>=.5 else 'negative'
def high(score):
    return 'high' if score>=71 else 'other'
def summary(ref,pred,labels):
    n=len(ref)
    assert n==len(pred)>0 and set(ref+pred)<=set(labels)
    cells=Counter(zip(ref,pred))
    matrix=[[cells[r,p] for p in labels] for r in labels]
    scores={}
    for lab in labels:
        tp=cells[lab,lab]
        a,b=ref.count(lab),pred.count(lab)
        scores[lab]=dict(support=a,precision=tp/b if b else 0,recall=tp/a if a else 0,f1=2*tp/(a+b) if a+b else 0)
    scores['macro']={k:statistics.mean(scores[l][k] for l in labels) for k in ('precision','recall','f1')}
    return dict(order=labels,rows_reference_columns_jev=matrix,per_class=scores,
                accuracy=sum(cells[l,l] for l in labels)/n,majority_accuracy=max(Counter(ref).values())/n)
def scores():
    jev=json.loads((root/'apple-scores.json').read_text())
    keys=['R%02d'%i for i in range(1,55)]
    ids=sorted(jev)
    import random
    random.Random(6893).shuffle(ids)
    with (root/'reference.csv').open(newline='') as f:
        rows=list(csv.DictReader(f))
    assert sorted(r['key'] for r in rows)==keys and len(jev)==54
    ref={r['key']:r for r in rows}
    s1=[ref[k]['sentiment'] for k in keys]
    s2=[tone(jev[i][0]) for i in ids]
    x=[int(ref[k]['importance']) for k in keys]
    y=[jev[i][1] for i in ids]
    assert all(0<=v<=100 for v in x+y)
    t=summary(list(map(high,x)),list(map(high,y)),IMPORTANCE)
    t['mean_absolute_error']=statistics.mean(abs(a-b) for a,b in zip(x,y))
    return {'sentiment':summary(s1,s2,SENTIMENT),'importance':t}
if __name__=='__main__':
    print(json.dumps(scores(),indent=2))
