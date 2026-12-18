"""Evaluate production reaction logic on the archived bars, as of Friday close."""
import sys,json
from collections import Counter
from jevmarket.dashboard.research import reaction
data=json.load(open(sys.argv[1]))
sessions=data['calendar']
end=sessions[-1]['close']
total=Counter()
for sym,rows in data['charts'].items():
    bars={r['time']:[r[k] for k in ('time','open','high','low','close','volume','session')] for r in rows}
    counts=Counter()
    for n in data['news']:
        if sym not in n['symbols']: continue
        stamp=n['published_at']
        move=reaction(bars,stamp,sessions,end)
        counts['pairs']+=1
        if move is None: continue
        counts['reaction']+=1
        if any(s['open']<=stamp<s['close'] for s in sessions) and (stamp//60)*60 not in bars:
            counts['unlinked with 5m']+=move['r_5m'] is not None
            counts['unlinked with 30m']+=move['r_30m'] is not None
        for key in ['r_5m','r_30m','r_session','vol_ratio_30m']:
            counts[key]+=move[key] is not None
        if move['r_30m'] is None:
            if move['baseline'] is None:counts['no baseline']+=1
            elif max(next(s['open'] for s in sessions if stamp<s['close']),-(-stamp//60)*60)+1800>next(s['close'] for s in sessions if stamp<s['close']): counts['late']+=1
            else:counts['gap']+=1
    total.update(counts)
    print(sym,counts)
print(total)
