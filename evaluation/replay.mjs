// Run with the project's tsx loader. Input is written by prepare.py.
import {readFileSync} from "node:fs";
const base=new URL('../frontend/workplace/src/',import.meta.url);
const {aggregateCandles,alignNewsToTradingCandle,groupImportantNews}=await import(new URL('alignment.ts',base));
const {filterNews}=await import(new URL('news.ts',base));
const {charts,calendar,news,apple}=JSON.parse(readFileSync(process.argv[2]));
let total=0,damaged=0,future=0,previous=0;
for (let [ticker,bars] of Object.entries(charts)){
  const candles=aggregateCandles(bars);
  const links=news.filter(n=>n.symbols.includes(ticker)).map(n=>alignNewsToTradingCandle(n,candles,calendar));
  const counts={};
  for (const n of links){
    total++;
    counts[n.alignment]=(counts[n.alignment]??0)+1;
    if(n.alignment==='same-candle'){
      const t=Math.floor(n.published_at/60)*60;
      const other=aggregateCandles(bars.filter(b=>b.time!==t));
      const lost=alignNewsToTradingCandle(n,other,calendar);
      if(lost.alignment!=='missing-minute'||lost.aligned_at!==null)throw Error('gap');
      damaged++;
      if(other.some(b=>b.time>=n.published_at))future++;
    }
    if(n.alignment==='next-session'){
      const closest=candles.reduce((l,r)=>Math.abs(l.time-n.published_at)<=Math.abs(r.time-n.published_at)?l:r);
      if(closest.time<n.published_at)previous++;
    }
  }
  console.log(ticker,bars.length,candles.length,links.length,counts);
  if(ticker==='AAPL' && apple){
    const aligned=apple.map(n=>alignNewsToTradingCandle(n,candles,calendar));
    const t=calendar.at(-1).open;
    const window={from:t,to:t};
    for (const sentiment of ['all','negative']){
      const items=filterNews(aligned,{order:'desc',window,minimum:null,sentiment});
      console.log(sentiment,items.length,items.map(n=>n.id));
    }
    for(const k of [65,71,75]){
      const groups=groupImportantNews(aligned,ticker,k);
      console.log(k,groups.length,groups.flatMap(g=>g.items).length,groups.find(g=>g.time===t)?.items.map(n=>n.id));
    }
    console.log('candles',candles.filter(b=>b.time>=t-66000&&b.time<t+900).slice(-4));
  }
}
console.log({total,damaged,future,previous});
