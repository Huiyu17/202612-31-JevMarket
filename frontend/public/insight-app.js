import {esc, icon, options, sign, newsOrder, mergeChart, patchHTML} from './live-ui.js';
import {t, date, language, setLanguage} from './locale.js';
import {createLiveChart} from './live-chart.js';

const $ = id => document.getElementById(id);
let priorCloses={};
const liveChart=createLiveChart({root:document,t,date,locale:()=>language});
let pageIndex=0, chartVersion=null, actionMessage='', deferredRender=false;
const PAGE_SIZE=20;
let watch = [], selected = '', span = '1D', rows = [], loaded = '', chartRequest = 0;
let cursor = null, stories = new Map(), activeStory = '', filter = '', direction = '', table = false;
let operator = false, health = null, message = '', alertTitle = '', account = '', limit = 20;
let membership = null, timer, running = false, reload = false, booted = false, lastRender = '';
const roles = {workspace:'stock', news:'news', list:'settings', status:'activity'};
const route = () => location.pathname === '/control' ? 'status' :
  ({'/events':'news','/settings':'list','/activity':'status'}[location.hash.slice(1)] ||
  (Object.hasOwn(roles,location.hash.slice(1)) ? location.hash.slice(1) : 'workspace'));
async function api(path, method='GET'){
  const response = await fetch('/api/'+path,{method,cache:'no-store',
    headers: method==='GET' ? {} : {'X-Jev-Action':'watchlist'}});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error||'error');
  return data;
}
const pct = v => v == null ? '—' : sign(v)+'%';
function notice(){
  $('notice').textContent = actionMessage ? t(actionMessage) : message ? t(message) : alertTitle ? t('newAlert')+' · '+alertTitle : '';
}
function shell(){
  const page = route(), pages = Object.keys(roles).filter(p=>p!=='status'||operator);
  const tickers=watch.map(q=>[q.symbol,q.symbol]);
  const picker=page==='workspace'||page==='news'?'<label class="picker"><select id="stock-picker" aria-label="'+t('select')+'">'+
    options(page==='news'?[['',t('all')],...tickers]:tickers,page==='news'?filter:selected)+'</select></label>':'';
  document.documentElement.lang=language==='zh'?'zh-CN':'en';
  document.title=t(page)+' · JevMarket Insight'; $('skip').textContent=t('skip');
  patchHTML($('sidebar'),'<a class="brand" href="/#workspace"><span>J</span><div>JevMarket<small>INSIGHT</small></div></a>'+
    '<div class="nav-label">'+t('desk')+'</div><nav>'+pages.map(p=>
      '<a class="nav-item '+(p===page?'active':'')+'" href="/#'+p+'">'+icon(roles[p],18)+t(p)+'</a>').join('')+
    '</nav><div class="nav-bottom">'+t('account')+' · '+esc(account)+'</div>');
  patchHTML($('topbar'),'<select class="mobile-select" id="page-picker" aria-label="'+t('menu')+'">'+
    options(pages.map(p=>[p,t(p)]),page)+'</select>'+picker+'<div class="language" role="group" aria-label="'+t('language')+'">'+
    ['en','zh'].map(v=>'<button data-lang="'+v+'" aria-pressed="'+(v===language)+'" lang="'+v+'">'+
      (v==='en'?'English':'中文')+'</button>').join('')+'</div>');
  $('heading').textContent=t(page);notice();
}
function chartPanel(){
  const q=watch.find(q=>q.symbol===selected);
  if(!q)return '<section class="card">'+t(booted?'none':'wait')+'</section>';
  const chart=liveChart.render({rows,symbol:selected,span,interval:5,priorCloses,stories:stories.values(),table,loading:!loaded});
  return '<section class="quote-strip"><div class="quote-main"><span>'+esc(q.symbol)+' <small>'+t('latest')+
    ' · USD</small></span><strong>'+(q.price?.toFixed(2)??'—')+'</strong></div><dl><div><dt>'+t('change')+
    '</dt><dd class="'+(q.change<0?'negative':'positive')+'">'+(q.change==null?t('prior'):pct(q.change))+'</dd></div><div><dt>'+t('latestAt')+'</dt><dd>'+date(q.at)+'</dd></div></dl></section>'+
    '<section class="card chart-card"><div class="card-heading chart-heading"><div><h2>'+esc(selected)+' · '+t('history')+'</h2><p>'+
    t(rows.some(r=>r[2]==null)?'partialCloses':'candles5')+'</p></div><div class="ranges">'+['1D','5D'].map(s=>'<button data-range="'+s+'" aria-pressed="'+
      (span===s)+'">'+t(s==='1D'?'d1':'d5')+'</button>').join('')+'<button id="table">'+t(table?'plot':'table')+
    '</button></div><div id="chart-legend" class="chart-legend" role="status" aria-live="off" aria-label="'+t('candleLegend')+'">'+chart.legend+'</div></div>'+(q.state==='loading'?'<p>'+t('loading')+'</p>':'')+chart.body+'</section>';
}
function ordered(){
  const scope=route()==='workspace'?selected:filter;
  return [...stories.values()].filter(n=>(!scope||n.symbols.includes(scope))&&(!direction||n.polarity===direction))
    .sort(newsOrder);
}
function badge(n){return n.polarity?t(n.polarity)+' · '+Math.round(n.confidence*100)+'%':t(n.status==='review'?'review':'pending');}
function visibleNews(){const items=ordered();pageIndex=Math.min(pageIndex,Math.max(0,Math.ceil(items.length/PAGE_SIZE)-1));return items.slice(pageIndex*PAGE_SIZE,(pageIndex+1)*PAGE_SIZE);}
function reading(items){return items.find(n=>n.story===activeStory)||stories.get(activeStory)||items[0];}
function feed(){
  const items=visibleNews(), current=reading(items), total=ordered().length;
  return '<section class="card"><div class="card-heading"><div><h2>'+t('news')+'</h2><p>'+t('ranked')+'</p></div></div>'+
    '<div class="ranges"><label class="news-filter">'+t('sentiment')+' <select id="direction" aria-label="'+t('sentiment')+'">'+options([['',t('allDirections')],['positive',t('positive')],['negative',t('negative')]],direction)+'</select></label></div>'+
    (items.map(n=>'<button class="feed-item sentiment-'+(n.polarity||'pending')+'" data-story="'+esc(n.story)+'" aria-pressed="'+(n===current)+'" aria-controls="article-detail"><span class="live-meta">'+esc(n.symbols.join(' · '))+' · '+date(n.at)+
      '</span><strong>'+esc(n.title)+'</strong><span class="news-signal '+(n.polarity||'')+'">'+badge(n)+'</span>'+
      (n===current?'<span class="reading-label">'+t('reading')+'</span>':'')+'</button>').join('')||'<p>'+t('noNews')+'</p>')+'<div class="ranges news-pages"><button data-page="-1" '+(pageIndex===0?'disabled':'')+'>'+t('previous')+'</button><span>'+(total?pageIndex+1:0)+' / '+Math.ceil(total/PAGE_SIZE)+'</span><button data-page="1" '+((pageIndex+1)*PAGE_SIZE>=total?'disabled':'')+'>'+t('next')+'</button></div></section>';
}
const nyClock = new Intl.DateTimeFormat('en-US', {
  timeZone:'America/New_York', weekday:'short', hour:'2-digit', minute:'2-digit', hourCycle:'h23'
});
function publicationContext(n){
  const stamp=Date.parse(n.published_at);
  if(!Number.isFinite(stamp))return t('publicationUnknown');
  const parts=Object.fromEntries(nyClock.formatToParts(stamp).map(part=>[part.type,part.value]));
  const minute=Number(parts.hour)*60+Number(parts.minute);
  let note='';
  if(['Sat','Sun'].includes(parts.weekday) || minute<570 || minute>=960)note=t('outsideHours');
  else if(route()==='workspace' && loaded && !rows.some(r=>Date.parse(r[0])===Math.floor(stamp/60000)*60000))note=t('noMinute');
  return t('published')+' · '+date(n.published_at)+(note?' · '+note:'');
}
function detail(){
  const n=reading(visibleNews());
  return '<section class="card" id="article-detail" tabindex="-1" aria-labelledby="article-detail-heading"><h2 id="article-detail-heading">'+t('selected')+'</h2><button id="back-news" class="live-action">'+t('backNews')+'</button><p class="live-meta">'+t('detailHint')+'</p>'+(n?'<p class="live-meta">'+esc(n.symbols.join(' · '))+' · '+t('updated')+' · '+date(n.at)+
    '</p><p class="live-meta publication">'+publicationContext(n)+'</p><h3>'+esc(n.title)+'</h3><p class="details">'+esc(n.summary)+'</p>'+
    (n.polarity?'<dl class="news-analysis"><div><dt>'+t('sentiment')+'</dt><dd class="'+n.polarity+'">'+t(n.polarity)+'</dd></div><div><dt>Jev · '+t('confidence')+'</dt><dd>'+Math.round(n.confidence*100)+'%</dd></div></dl>':
      '<p class="news-signal">'+badge(n)+'</p>'):'<p>'+t('choose')+'</p>')+'</section>';
}
function watchlist(){
  return '<section class="card"><div class="card-heading"><h2>'+t('manage')+'</h2><span>'+watch.length+' / '+limit+'</span></div>'+
    '<form id="add"><label>'+t('ticker')+' <input id="symbol" required pattern="[A-Za-z][A-Za-z0-9]{0,8}([.\\-][A-Za-z0-9]{1,3})?" maxlength="13" autocomplete="off" placeholder="'+t('example')+'"></label> <button class="live-action">'+
    t('add')+'</button></form><ul class="settings-list">'+watch.map(q=>'<li><b>'+esc(q.symbol)+'</b><span>'+pct(q.change)+'</span><button class="live-action" data-remove="'+esc(q.symbol)+'">'+
    t('remove')+'</button></li>').join('')+'</ul></section>';
}
function statusPanel(){
  if (!health) return '<section class="card">'+t(operator?'wait':'forbidden')+'</section>';
  const age=(n,key)=>n==null?t(key==='pending_age'?'emptyPending':'never'):new Intl.NumberFormat(language).format(n)+' '+t('seconds')+' '+t('ago');
  const row=(a,b)=>'<div class="health-row"><span>'+a+'</span><strong>'+b+'</strong></div>';
  const card=(name,content)=>'<section class="card"><h2>'+t(name)+'</h2>'+content+'</section>';
  return card('fresh',['bar_age','pending_age','jev_age'].map(k=>row(t(k),age(health[k],k))).join(''))+
    card('services',['Alpaca market','Alpaca news','Jev','Spark'].map(k=>{const r=health.services[k];return row(t(k),r?t(r.ok?'ok':'failed')+' · '+date(r.at)+' · '+r.latency_ms+' ms':t('never'));}).join(''))+
    card('workers',Object.entries(health.workers).map(([k,v])=>row(t(k==='news'?'newsWorker':'market'),age(v))).join(''))+
    card('queue',Object.entries(health.queue).map(([k,v])=>row(t(k==='pending'?'queuePending':k),v)).join('')||t('clear'));
}
function render(force=false){
  const selection=window.getSelection();
  if(!force && selection && !selection.isCollapsed && $('body').contains(selection.anchorNode)){deferredRender=true;notice();return;}
  deferredRender=false;
  const key=JSON.stringify([route(),language,watch,selected,span,loaded,table,activeStory,filter,direction,cursor,health,operator,booted,pageIndex,rows,priorCloses]);
  if(!force && key===lastRender){notice();return;}
  lastRender=key;
  const followLatest=liveChart.isFollowingLatest();
  const input=$('symbol'), draft=input?.value, focus=document.activeElement?.id, focusStory=document.activeElement?.dataset?.story;
  shell();
  const page=route();
  if(page==='list') patchHTML($('body'),watchlist());
  else if(page==='status') patchHTML($('body'),statusPanel());
  else patchHTML($('body'),'<div class="live-grid"><div>'+(page==='workspace'?chartPanel():'')+feed()+'</div><div>'+detail()+'</div></div>');
  if(followLatest)liveChart.followLatest();
  if(draft && $('symbol')) $('symbol').value=draft;
  if(focus && $(focus)) $(focus).focus({preventScroll:true});
  if(focusStory) [...document.querySelectorAll('[data-story]')].find(b=>b.dataset.story===focusStory)?.focus({preventScroll:true});
  liveChart.sync();
}
async function readChart(){
  const id=++chartRequest,q=watch.find(x=>x.symbol===selected);
  if(!q || route()!=='workspace') return;
  const key=[selected,span,q.version].join('/');
  if(loaded===key) return;
  const data=await api('chart?format=candles&symbol='+encodeURIComponent(selected)+'&range='+span+(chartVersion==null?'':'&after='+chartVersion));
  if(id===chartRequest){rows=mergeChart(rows,data);priorCloses=data.prior_closes||{};chartVersion=data.version??null;loaded=key;render();}
}
function choose(symbol,range){
  chartRequest++;if(selected!==symbol){pageIndex=0;activeStory='';}selected=symbol;span=range;loaded='';chartVersion=null;rows=[];priorCloses={};render();
  readChart().catch(()=>{message='offline';notice();});
}
function pollDelay(){
  const fresh=watch.some(q=>q.at && Date.now()-Date.parse(q.at)<10*60*1000);
  return fresh?15000:60000;
}
async function refresh(){
  if(document.hidden) return;
  if(running){reload=true;return;}
  running=true;clearTimeout(timer);
  try{
    const state=await api('quotes');operator=state.operator;watch=state.quotes;account=state.user;limit=state.limit;booted=true;
    const members=watch.map(q=>q.symbol).join(',');
    if(members!==membership){
      membership=members;cursor=null;stories.clear();alertTitle='';activeStory='';
      if(!watch.some(q=>q.symbol===filter)) filter='';
      if(!watch.some(q=>q.symbol===selected)){selected=watch[0]?.symbol||'';rows=[];loaded='';chartVersion=null;pageIndex=0;chartRequest++;}
    }
    let more;
    const completions=[];
    do{
      const initial=cursor===null;
      const page=await api('news'+(initial?'':'?after='+cursor));
      for(const n of page.items){
        if(!n.symbols.length){stories.delete(n.story);continue;}
        const previous=stories.get(n.story);
        stories.set(n.story,n);
        // A combined Jev result completes a revision even when it already has a score.
        if(!initial && n.status==='done' &&
           (previous?.revision!==n.revision || previous?.status!=='done')) completions.push(n);
      }
      cursor=page.cursor;more=page.more;
    }while(more);
    const currentAlerts=completions.filter(n=>stories.get(n.story)?.revision===n.revision)
      .sort(newsOrder);
    if(currentAlerts.length) alertTitle=currentAlerts[0].title;
    else if(alertTitle && ![...stories.values()].some(n=>n.title===alertTitle && n.status==='done')) alertTitle='';
    // Keep the same recent-story window as a new visit.
    const byTime=[...stories.values()].sort(newsOrder);
    for (const n of byTime.slice(250)) stories.delete(n.story);
    if(route()==='status' && operator) health=await api('status');
    await readChart();message='';
  }catch(err){
    if(err.message==='cursor'){cursor=null;stories.clear();}
    message=err.message==='forbidden'?'forbidden':'offline';
  }finally{
    render();running=false;if(!document.hidden)timer=setTimeout(refresh,reload?0:pollDelay());reload=false;
  }
}
document.addEventListener('change',e=>{
  if(e.target.id==='stock-picker'){
    if(route()==='news'){filter=e.target.value;pageIndex=0;activeStory='';render();}
    else choose(e.target.value,span);
  }
  if(e.target.id==='page-picker') location.href='/#'+e.target.value;
  if(e.target.id==='direction'){direction=e.target.value;pageIndex=0;activeStory='';render();}
});
async function modify(symbol,method){
  actionMessage='';notice();
  try{await api('watchlist/'+encodeURIComponent(symbol),method);if($('symbol'))$('symbol').value='';await refresh();}
  catch(err){actionMessage=['invalid_symbol','limit','validation_unavailable'].includes(err.message)?err.message:'error';notice();}
}
document.addEventListener('invalid',e=>{if(e.target.id==='symbol'){actionMessage='invalid_symbol';notice();}},true);
document.addEventListener('submit',e=>{if(e.target.id==='add'){e.preventDefault();modify($('symbol').value.trim().toUpperCase(),'PUT');}});
document.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.lang){setLanguage(b.dataset.lang);render();}
  if(b.dataset.range)choose(selected,b.dataset.range);
  if(b.id==='table'){table=!table;render();}
  if(b.dataset.story){
    activeStory=b.dataset.story;
    if(b.classList.contains('chart-story')){
      const index=ordered().findIndex(n=>n.story===activeStory);
      if(index>=0)pageIndex=Math.floor(index/PAGE_SIZE);
    }
    render();
    const panel=$('article-detail');
    if(matchMedia('(max-width:850px)').matches)panel.scrollIntoView({block:'start'});
    panel.focus({preventScroll:true});
  }
  if(b.id==='back-news'){
    const target=document.querySelector('.feed-item[aria-pressed=true]') || document.querySelector('.feed-item') || $('direction');
    target?.focus();
  }
  if(b.dataset.page){pageIndex+=Number(b.dataset.page);activeStory='';render();document.querySelector('.feed-item')?.focus();}
  if(b.dataset.remove)modify(b.dataset.remove,'DELETE');
});
document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden)refresh();});
document.addEventListener('selectionchange',()=>{if(deferredRender && window.getSelection()?.isCollapsed)render();});
document.addEventListener('input',e=>{if(e.target.id==='symbol'){actionMessage='';notice();}});
window.addEventListener('hashchange',()=>{pageIndex=0;activeStory='';render(true);refresh();});render(true);refresh();
