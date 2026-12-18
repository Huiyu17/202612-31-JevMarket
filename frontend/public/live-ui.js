export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={stock:'M3 3v18h18 M7 13V6 M5 8h4v4H5 M14 17V5 M12 9h4v5h-4 M21 13V2 M19 5h4v5h-4',news:'M4 3h16v18H4z M8 7h8 M8 11h8 M8 15h5',activity:'M3 12h4l3-7 4 14 3-7h4',settings:'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',info:'M12 11v6 M12 7h.01 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18'};
export const icon=(name,size=18)=>`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]||paths.info}"/></svg>`;
export const options=(items,value)=>items.map(([id,text])=>`<option value="${esc(id)}" ${String(id)===String(value)?'selected':''}>${esc(text)}</option>`).join('');
export const sign=(v,d=2)=>v==null?'—':`${v>=0?'+':'−'}${Math.abs(v).toFixed(d)}`;

export const newsOrder = (a,b) => Date.parse(b.at)-Date.parse(a.at) || b.seq-a.seq;
export function mergeChart(rows, data){
  // Older servers ignore format=candles and send [minute, close, session].
  const incoming=data.rows.map(row=>row.length===3 ? [row[0],null,null,null,row[1],null,row[2]] : row);
  if(data.reset || !data.sessions) return incoming;
  const merged=new Map(rows.map(r=>[r[0],r]));
  for(const row of incoming) merged.set(row[0],row);
  return [...merged.values()].filter(r=>data.sessions.includes(r[6])).sort((a,b)=>a[0].localeCompare(b[0]));
}
// Preserve unchanged DOM nodes, focused controls and browser text selections.
export function patchHTML(target, html){
  const template=document.createElement('template');template.innerHTML=html;
  const key=n=>n.nodeType===1?(n.id || n.dataset.story || ''):'';
  function patch(parent, source){
    let current=parent.firstChild;
    for(const wanted of source.childNodes){
      if(key(wanted) && key(current??{})!==key(wanted)){
        const found=[...parent.childNodes].find(n=>key(n)===key(wanted));
        if(found) {parent.insertBefore(found,current);current=found;}
      }
      if(!current){parent.append(wanted.cloneNode(true));continue;}
      if(current.nodeType!==wanted.nodeType || current.nodeName!==wanted.nodeName || key(current)!==key(wanted)){
        const replacement=wanted.cloneNode(true);parent.replaceChild(replacement,current);current=replacement;
      }else if(current.nodeType===3){
        if(current.nodeValue!==wanted.nodeValue) current.nodeValue=wanted.nodeValue;
      }else if(current.nodeType===1){
        if(current.tagName==='SELECT' && current===document.activeElement){current=current.nextSibling;continue;}
        for(const a of [...current.attributes]) if(!wanted.hasAttribute(a.name)) current.removeAttribute(a.name);
        for(const a of wanted.attributes) if(current.getAttribute(a.name)!==a.value) current.setAttribute(a.name,a.value);
        patch(current,wanted);
      }
      current=current.nextSibling;
    }
    while(current){const next=current.nextSibling;current.remove();current=next;}
  }
  patch(target,template.content);
}

// Aggregate only contiguous source minutes inside a wall-clock bucket. Keep source
// minutes so news never attaches to an absent minute inside a partial 5-minute bar.
export function aggregateBars(rows){
  const result=[];
  for(const row of rows){
    const minute=Date.parse(row[0]), bucket=Math.floor(minute/(5*60000));
    const last=result.at(-1);
    if(last && last.bucket===bucket && last.row[6]===row[6] && minute===last.end){
      last.row[2]=last.row[2]==null || row[2]==null ? null : Math.max(last.row[2],row[2]);
      last.row[3]=last.row[3]==null || row[3]==null ? null : Math.min(last.row[3],row[3]);
      last.row[4]=row[4];last.row[5]=last.row[5]==null||row[5]==null?null:last.row[5]+row[5];
      last.minutes.push(minute);last.end=minute+60000;
    }else result.push({row:[...row],bucket,minutes:[minute],end:minute+60000});
  }
  return result;
}
export function alignNews(bars, stories, symbol){
  const minuteIndex=new Map();
  bars.forEach((b,i)=>b.minutes.forEach(m=>minuteIndex.set(m,i)));
  const groups=new Map();
  for(const n of stories){
    if(n.status!=='done' || !['positive','negative','neutral'].includes(n.polarity) || !n.symbols.includes(symbol))continue;
    const stamp=Date.parse(n.published_at), index=minuteIndex.get(Math.floor(stamp/60000)*60000);
    if(index===undefined)continue;
    if(!groups.has(index))groups.set(index,[]);
    groups.get(index).push(n);
  }
  return [...groups].sort(([a],[b])=>a-b).map(([index,items])=>({index,
    items:items.sort((a,b)=>Date.parse(b.published_at)-Date.parse(a.published_at)||b.seq-a.seq)}));
}
export const dailyChange=(close,prior)=>prior ? (close/prior-1)*100 : null;
