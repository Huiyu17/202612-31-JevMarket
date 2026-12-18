import {esc, sign, aggregateBars, alignNews, dailyChange} from './live-ui.js';

const TOP=24, PRICE_BOTTOM=208, MARKER_Y=220, VOLUME_BOTTOM=290, AXIS_TOP=298, HEIGHT=315;
const candleColors={positive:'#087950',negative:'#b43248'};
const newsColors={positive:'#16a34a',negative:'#dc2626',neutral:'#2563eb'};
const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));

// Prefer empty plot space for a compact preview. Keep the plot stable and use
// the clearest material when dense candles leave no completely empty rectangle.
export function newsPopoverPosition({width,axisTop,anchor,cardWidth,cardHeight,obstacles=[],top=8}){
  const leftEdge=width>200?56:0,gap=8;
  const beside=Math.max(anchor.x-leftEdge-gap-12,width-gap-anchor.x-12);
  const w=Math.min(cardWidth,Math.max(1,width-leftEdge-gap*2),beside>=160?beside:Infinity);
  const h=Math.min(cardHeight,160),bottom=Math.min(axisTop-gap,anchor.y-12);
  obstacles=obstacles.filter(r=>r.right>leftEdge&&r.left<width&&r.bottom>top&&r.top<bottom);
  const xs=[anchor.x+12,anchor.x-w-12,leftEdge+gap,width-w-gap,
    ...obstacles.flatMap(r=>[r.right+gap,r.left-w-gap])];
  const ys=[top,bottom-h,...obstacles.flatMap(r=>[r.bottom+gap,r.top-h-gap])];
  const positions=(values,lo,hi)=>[...new Set(values.map(v=>clamp(v,lo,hi)))].slice(0,16);
  const candidates=positions(xs,leftEdge+gap,Math.max(leftEdge+gap,width-w-gap)).flatMap(x=>
    positions(ys,top,Math.max(top,bottom-h)).map(y=>({left:x,top:y,width:w,height:h})));
  const empty=p=>obstacles.every(r=>p.left>=r.right||p.left+p.width<=r.left||p.top>=r.bottom||p.top+p.height<=r.top);
  const distance=p=>Math.abs(p.left+p.width/2-anchor.x)+Math.abs(p.top+p.height/2-anchor.y)*.25+
    (p.left<anchor.x+10&&p.left+p.width>anchor.x-10?100:0);
  const safe=candidates.filter(empty).sort((a,b)=>distance(a)-distance(b));
  if(safe.length)return {...safe[0],mode:'floating',overCandles:false};
  const overlap=p=>obstacles.reduce((sum,r)=>sum+
    Math.max(0,Math.min(p.left+p.width,r.right)-Math.max(p.left,r.left))*
    Math.max(0,Math.min(p.top+p.height,r.bottom)-Math.max(p.top,r.top)),0);
  candidates.sort((a,b)=>overlap(a)-overlap(b)||distance(a)-distance(b));
  return {...candidates[0],mode:'floating',overCandles:true};
}

// Native SVG component. render() supplies the header legend and chart body;
// sync() restores interaction after the app's DOM-preserving patchHTML update.
export function createLiveChart({root,t,date,locale}){
  const $=id=>root.getElementById(id);
  const number=v=>v==null?'—':new Intl.NumberFormat(locale(),{maximumFractionDigits:0}).format(v);
  const price=v=>v==null?'—':v.toFixed(2);
  const percent=v=>v==null?'—':sign(v)+'%';
  let model,context='',hoverTime=null,newsTime=null,pinned=false,closeTimer,frame;
  let legendKey='',newsKey='',newsPage=0,revealing=false,revealFrame;
  const listeners=new AbortController();
  const listen=(event,fn,options={})=>root.addEventListener(event,fn,{...options,signal:listeners.signal});
  const indexAtTime=time=>model?.bars.findIndex(b=>b.row[0]===time)??-1;

  function legendHTML(index){
    const r=model?.bars[index]?.row;
    if(!r)return `<span>${t(model?.loading?'wait':'empty')}</span>`;
    const change=dailyChange(r[4],model.priorCloses[r[6]]);
    const fields=[['O',price(r[1])],['H',price(r[2])],['L',price(r[3])],['C',price(r[4])],
      [t('legendChange'),percent(change)], [t('legendVolume'),number(r[5])]];
    return `<time datetime="${esc(r[0])}">${date(r[0])}</time>`+fields.map(([label,value],i)=>
      `<span class="legend-field ${i===4?'legend-change '+(change==null||change===0?'':change>0?'positive':'negative'):''}"><span aria-hidden="true"> · </span>${label} ${value}</span>`).join('');
  }
  function candleInfo(index){
    const r=model.bars[index].row;
    return date(r[0])+' · '+['open','high','low','close'].map((k,i)=>t(k)+': '+price(r[i+1])).join(' · ')+
      ' · '+t('change')+': '+percent(dailyChange(r[4],model.priorCloses[r[6]]))+' · '+t('volume')+': '+number(r[5]);
  }
  function drawLegend(index){
    if(!model?.bars.length)return;
    const i=index>=0?index:model.bars.length-1,r=model.bars[i].row;
    const key=JSON.stringify([r,model.priorCloses[r[6]],locale()]);
    if(key!==legendKey && $('chart-legend')){$('chart-legend').innerHTML=legendHTML(i);legendKey=key;}
    $('chart-legend')?.setAttribute('data-at',r[0]);
  }
  function resetCandle(){
    hoverTime=null;drawLegend(-1);
    if($('chart-crosshair'))$('chart-crosshair').setAttribute('hidden','');
  }
  function showCandle(index,y){
    if(index<0){resetCandle();return;}
    hoverTime=model.bars[index].row[0];drawLegend(index);
    const cross=$('chart-crosshair');if(!cross)return;
    cross.removeAttribute('hidden');
    const vertical=cross.querySelector('.crosshair-x'),horizontal=cross.querySelector('.crosshair-y');
    vertical.setAttribute('x1',model.xs[index]);vertical.setAttribute('x2',model.xs[index]);
    horizontal.setAttribute('y1',clamp(y??model.y(model.bars[index].row[4]),TOP,PRICE_BOTTOM));
    horizontal.setAttribute('y2',horizontal.getAttribute('y1'));
  }
  function highlightNews(index){
    root.querySelectorAll('[data-news-marker]').forEach(el=>{
      const active=Number(el.dataset.newsMarker)===index;
      el.classList.toggle('is-active',active);el.setAttribute('aria-expanded',String(active));
    });
  }
  function hideNews(){
    clearTimeout(closeTimer);pinned=false;newsTime=null;newsKey='';highlightNews(-1);
    if($('news-popover'))$('news-popover').hidden=true;
  }
  function scheduleHide(){
    clearTimeout(closeTimer);if(!pinned)closeTimer=setTimeout(hideNews,180);
  }
  function positionNews(index){
    const tip=$('news-popover'),stage=$('candle-stage'),svg=stage?.querySelector('.price-chart');
    if(!tip||!stage||!svg)return;
    const bounds=stage.getBoundingClientRect(),rect=svg.getBoundingClientRect(),scale=rect.width/model.width;
    const plotTop=rect.top-bounds.top;
    const x=rect.left-bounds.left+model.xs[model.news[index].index]*scale;
    if(x<56||x>bounds.width){hideNews();return;}
    const obstacles=model.bars.map((b,i)=>{
      const r=b.row,xx=rect.left-bounds.left+model.xs[i]*scale,half=Math.max(2,model.bodyWidth/2*scale);
      return {left:xx-half-6,right:xx+half+6,top:plotTop+model.y(r[2]??r[4])*scale-6,
        bottom:plotTop+Math.max(model.y(r[3]??r[4]),Math.min(model.y(r[1]??r[4]),model.y(r[4]))+1.5)*scale+6};
    });
    const options={width:bounds.width,axisTop:plotTop+AXIS_TOP*scale,
      anchor:{x,y:plotTop+MARKER_Y*scale},cardWidth:256,obstacles};
    tip.style.width=newsPopoverPosition({...options,cardHeight:0}).width+'px';
    const placement=newsPopoverPosition({...options,cardHeight:tip.getBoundingClientRect().height});
    tip.dataset.overCandles=String(placement.overCandles);
    Object.assign(tip.style,{left:placement.left+'px',top:placement.top+'px',width:placement.width+'px'});
  }
  function newsHTML(group){
    newsPage=Math.min(newsPage,group.items.length-1);
    const n=group.items[newsPage];
    return `<div class="news-popover-heading"><span>${t('newsPreview')} <span class="news-position">${newsPage+1} / ${group.items.length}</span></span><div class="news-card-actions">${group.items.length>1?`<button data-news-step="-1" aria-label="${t('previous')}" ${newsPage===0?'disabled':''}>‹</button><button data-news-step="1" aria-label="${t('next')}" ${newsPage===group.items.length-1?'disabled':''}>›</button>`:''}<button id="close-news-popover" aria-label="${t('dismiss')}">×</button></div></div>`+
      `<button class="chart-story" data-story="${esc(n.story)}"><strong>${esc(n.title)}</strong><span class="chart-story-meta"><span class="${esc(n.polarity)}">${t(n.polarity)}</span><span>Jev Confidence · ${(n.confidence*100).toFixed(1)}%</span></span><time datetime="${esc(n.published_at)}" aria-label="${t('published')} · ${date(n.published_at)}">${t('publishedShort')} · ${date(n.published_at)}</time></button>`;
  }
  function revealNews(index){
    const stage=$('candle-stage'),scroll=stage?.querySelector('.chart-scroll'),svg=stage?.querySelector('.price-chart');
    if(!scroll||!svg)return;
    const bounds=stage.getBoundingClientRect(),rect=svg.getBoundingClientRect();
    const x=rect.left-bounds.left+model.xs[model.news[index].index]*rect.width/model.width;
    const delta=x<64?x-64:x>bounds.width-16?x-(bounds.width-16):0;
    if(delta)preserveHoverScroll(scroll,scroll.scrollLeft+delta);
  }
  function preserveHoverScroll(scroll,left){
    revealing=true;scroll.scrollLeft=left;
    cancelAnimationFrame(revealFrame);revealFrame=requestAnimationFrame(()=>{revealing=false;});
  }
  function showNews(index,pin=false,reveal=false){
    const tip=$('news-popover'),group=model?.news[index];if(!tip||!group||pinned&&!pin)return;
    clearTimeout(closeTimer);pinned=pin||pinned;
    const time=model.bars[group.index].row[0];if(newsTime!==time)newsPage=0;newsTime=time;
    if(reveal)revealNews(index);
    const key=JSON.stringify([group.items,locale(),newsPage]);
    if(key!==newsKey){
      tip.innerHTML=newsHTML(group);
      newsKey=key;
    }
    tip.hidden=false;highlightNews(index);positionNews(index);
  }
  function render(input){
    const nextContext=[input.symbol,input.span,input.interval,input.table].join('/');
    if(nextContext!==context){hideNews();hoverTime=null;context=nextContext;}
    const bars=aggregateBars(input.rows,input.interval),news=alignNews(bars,input.stories,input.symbol);
    let slot=0;
    const slots=bars.map((b,i)=>{if(i&&(b.row[6]!==bars[i-1].row[6]||Date.parse(b.row[0])!==bars[i-1].end))slot++;return slot++;});
    const width=Math.max(730,slot*7+80),step=(width-80)/Math.max(1,slot),bodyWidth=Math.min(12,step*.65);
    const lo=Math.min(...bars.map(b=>b.row[3]??b.row[4])),hi=Math.max(...bars.map(b=>b.row[2]??b.row[4])),pad=Math.max((hi-lo)*.12,.05);
    const y=p=>40+(hi+pad-p)/(hi-lo+2*pad)*160,xs=slots.map(s=>60+(s+.5)*step);
    model={...input,bars,news,width,step,bodyWidth,y,xs};legendKey='';
    const openGroup=news.find(g=>bars[g.index].row[0]===newsTime);
    const popup=openGroup?newsHTML(openGroup):'',popupStyle=$('news-popover')?.getAttribute('style')||'';
    newsKey=openGroup?JSON.stringify([openGroup.items,locale(),newsPage]):'';
    const active=indexAtTime(hoverTime),legend=legendHTML(active>=0?active:bars.length-1);
    if(!bars.length)return {legend,body:`<p>${t(input.loading?'wait':'empty')}</p>`};
    if(input.table)return {legend,body:`<div class="chart-data" tabindex="0"><table><caption>${esc(input.symbol)} · ${t(input.interval===1?'m1':'m5')}</caption><thead><tr>${['time','open','high','low','close','change','volume'].map(k=>`<th scope="col">${t(k)}</th>`).join('')}</tr></thead><tbody>${bars.map(({row:r})=>`<tr><td>${date(r[0])}</td>${r.slice(1,5).map(v=>`<td>${price(v)}</td>`).join('')}<td>${percent(dailyChange(r[4],input.priorCloses[r[6]]))}</td><td>${number(r[5])}</td></tr>`).join('')}</tbody></table></div>`};
    const levels=[hi,(hi+lo)/2,lo];
    const grid=levels.map(p=>`<line x1="56" x2="${width-20}" y1="${y(p)}" y2="${y(p)}" class="chart-grid"/>`).join('');
    const axis=levels.map(p=>`<text x="2" y="${y(p)+4}">${price(p)}</text>`).join('');
    const maxVolume=Math.max(1,...bars.map(b=>b.row[5]??0));
    const candles=bars.map((b,i)=>{
      const r=b.row,xx=xs[i],color=candleColors[r[4]>=r[1]?'positive':'negative'],vh=(r[5]??0)/maxVolume*40;
      const mark=r[2]==null?`<circle class="close-point" cx="${xx}" cy="${y(r[4])}" r="2.5" fill="currentColor"/>`:
        `<line class="wick" x1="${xx}" x2="${xx}" y1="${y(r[2])}" y2="${y(r[3])}" stroke="${color}"/><rect class="candle-body" x="${xx-bodyWidth/2}" y="${Math.min(y(r[1]),y(r[4]))}" width="${bodyWidth}" height="${Math.max(1.5,Math.abs(y(r[1])-y(r[4])))}" fill="${color}"/>`;
      return `<g class="candle" id="candle-${Date.parse(r[0])}" data-candle="${i}" tabindex="0" role="button" aria-label="${esc(candleInfo(i))}"><rect class="candle-hit" x="${xx-step/2}" y="${TOP}" width="${step}" height="${VOLUME_BOTTOM-TOP}" fill="transparent"/>${mark}${r[5]==null?'':`<rect class="volume-bar" x="${xx-bodyWidth/2}" y="${VOLUME_BOTTOM-vh}" width="${bodyWidth}" height="${vh}" fill="${color}" opacity=".65"/>`}</g>`;
    }).join('');
    const markers=news.map((g,i)=>{
      const xx=xs[g.index],color=newsColors[g.items[0].polarity]||newsColors.neutral;
      return `<g class="news-marker" data-news-marker="${i}" style="--news-color:${color}" role="button" tabindex="0" aria-label="${t('newsMarker')} · ${g.items.length}" aria-controls="news-popover" aria-expanded="false"><rect class="marker-hit" x="${xx-6}" y="${TOP}" width="12" height="${MARKER_Y-TOP+10}" fill="transparent"/><line class="news-anchor" x1="${xx}" x2="${xx}" y1="${TOP}" y2="${MARKER_Y}"/><circle class="news-dot" cx="${xx}" cy="${MARKER_Y}" r="${g.items.length>1?8:4.5}" fill="${color}" stroke="white" stroke-width="2"/>${g.items.length>1?`<text class="marker-count" x="${xx}" y="${MARKER_Y+3}" text-anchor="middle">${g.items.length}</text>`:''}</g>`;
    }).join('');
    return {legend,body:`<div class="candle-wrap" id="candle-stage"><svg class="price-axis" viewBox="0 0 56 ${HEIGHT}" aria-hidden="true">${axis}</svg><div class="chart-scroll" tabindex="0" aria-label="${t('history')}"><svg class="price-chart" style="width:${width}px" viewBox="0 0 ${width} ${HEIGHT}" role="group" aria-label="${esc(input.symbol)} · ${t('history')}">${grid}<line x1="56" x2="${width-20}" y1="235" y2="235" class="chart-grid"/>${candles}${markers}<g id="chart-crosshair" class="chart-crosshair" aria-hidden="true" hidden><line class="crosshair-x" y1="${TOP}" y2="${PRICE_BOTTOM}"/><line class="crosshair-y" x1="56" x2="${width-20}"/></g></svg></div><span class="chart-volume-label">${t('volume')}</span><div class="chart-time-axis" aria-hidden="true"><time id="chart-time-start" class="chart-time">${date(bars[0].row[0])}</time><time id="chart-time-end" class="chart-time">${date(bars.at(-1).row[0])}</time></div><div id="news-popover" class="news-popover" role="region" aria-label="${t('newsMarker')}" style="${esc(popupStyle)}" ${openGroup?'':'hidden'}>${popup}</div></div><p class="chart-scroll-hint live-meta">${t('chartScroll')}</p>`};
  }
  function timeAxis(){
    const stage=$('candle-stage'),svg=stage?.querySelector('.price-chart');if(!svg||!model?.bars.length)return;
    const bounds=stage.getBoundingClientRect(),rect=svg.getBoundingClientRect(),scale=rect.width/model.width;
    const visible=model.xs.map((x,i)=>({x:rect.left-bounds.left+x*scale,i})).filter(p=>p.x>=56&&p.x<=bounds.width-8);
    if(!visible.length)return;
    const first=$('chart-time-start'),last=$('chart-time-end');
    first.textContent=date(model.bars[visible[0].i].row[0]);
    last.textContent=date(model.bars[visible.at(-1).i].row[0]);last.hidden=visible.length===1;
  }
  function isFollowingLatest(){
    const scroll=$('candle-stage')?.querySelector('.chart-scroll');
    return !scroll||!model?.bars.length||scroll.scrollLeft+scroll.clientWidth>=model.xs.at(-1)+model.bodyWidth/2;
  }
  function followLatest(){
    const scroll=$('candle-stage')?.querySelector('.chart-scroll');
    if(scroll&&model?.bars.length&&!isFollowingLatest())preserveHoverScroll(scroll,Math.max(0,model.xs.at(-1)+20-scroll.clientWidth));
  }
  function sync(){
    if(!$('candle-stage')){resetCandle();hideNews();return;}
    timeAxis();
    const index=indexAtTime(hoverTime);
    if(index>=0)showCandle(index);else resetCandle();
    const newsIndex=model.news.findIndex(g=>model.bars[g.index].row[0]===newsTime);
    if(newsIndex>=0)showNews(newsIndex,pinned);else hideNews();
  }
  function pointerMove(e){
    if(e.target.closest('#news-popover')){clearTimeout(closeTimer);return;}
    const svg=e.target.closest('.price-chart');if(!svg||!model?.bars.length)return;
    const rect=svg.getBoundingClientRect(),scale=model.width/rect.width;
    const x=(e.clientX-rect.left)*scale,y=(e.clientY-rect.top)*scale;
    const index=model.xs.findIndex(xx=>Math.abs(xx-x)<=model.step/2);
    if(y>=TOP&&y<=VOLUME_BOTTOM)showCandle(index,y);else resetCandle();
    const near=model.news.map((g,i)=>({i,d:Math.abs(model.xs[g.index]-x)})).sort((a,b)=>a.d-b.d)[0];
    if(y>=TOP&&y<=MARKER_Y+10&&near&&near.d<=6*scale)showNews(near.i);
    else scheduleHide();
  }
  listen('pointermove',pointerMove);
  listen('pointerout',e=>{
    const scroll=e.target.closest('.chart-scroll');
    if(scroll&&!scroll.contains(e.relatedTarget)&&!e.relatedTarget?.closest?.('#news-popover'))resetCandle();
    const stage=e.target.closest('#candle-stage');
    if(stage&&!stage.contains(e.relatedTarget)){resetCandle();scheduleHide();}
  });
  listen('focusin',e=>{
    const candle=e.target.closest('[data-candle]'),marker=e.target.closest('[data-news-marker]');
    if(candle)showCandle(Number(candle.dataset.candle));
    else if(marker){showCandle(model.news[Number(marker.dataset.newsMarker)].index);showNews(Number(marker.dataset.newsMarker),false,true);}
    else if(!e.target.closest('#candle-stage')){resetCandle();if(!pinned)hideNews();}
  });
  listen('pointerdown',e=>{
    const marker=e.target.closest('[data-news-marker]');
    if(marker&&e.button===0){e.preventDefault();showNews(Number(marker.dataset.newsMarker),true,true);}
  });
  listen('click',e=>{
    const step=e.target.closest('[data-news-step]');
    if(step){
      const index=model.news.findIndex(g=>model.bars[g.index].row[0]===newsTime);
      newsPage+=Number(step.dataset.newsStep);showNews(index,true);return;
    }
    const marker=e.target.closest('[data-news-marker]');
    if(marker){showNews(Number(marker.dataset.newsMarker),true,true);return;}
    if(e.target.closest('#close-news-popover')){
      const active=root.querySelector('.news-marker.is-active');hideNews();active?.focus({preventScroll:true});hideNews();
    }else if(!e.target.closest('#news-popover')||e.target.closest('.chart-story'))hideNews();
  });
  listen('keydown',e=>{
    if(e.key==='Escape')hideNews();
    const marker=e.target.closest('[data-news-marker]');
    if(marker&&(e.key==='Enter'||e.key===' ')){e.preventDefault();showNews(Number(marker.dataset.newsMarker),true,true);}
  });
  const reposition=()=>{
    cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{
      timeAxis();
      const index=model?.news.findIndex(g=>model.bars[g.index].row[0]===newsTime)??-1;
      if(index>=0)positionNews(index);
    });
  };
  listen('scroll',e=>{if(e.target.matches?.('.chart-scroll')&&!revealing)resetCandle();reposition();},{capture:true});
  root.defaultView.addEventListener('resize',reposition,{signal:listeners.signal});
  return {render,sync,followLatest,isFollowingLatest,destroy(){listeners.abort();clearTimeout(closeTimer);cancelAnimationFrame(frame);cancelAnimationFrame(revealFrame);}};
}
