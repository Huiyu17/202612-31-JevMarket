// Every application-owned string on the live desk uses this catalog.
const copy = {
  candleLegend:['Candle data','K 线行情'],legendChange:['Chg','涨跌'],legendVolume:['Vol','量'],
  candles1:['1-minute candles · IEX · USD','1分钟 K 线 · IEX · 美元'],
  candles5:['5-minute candles · IEX · USD','5分钟 K 线 · IEX · 美元'],
  neutral:['Neutral','中性'],publishedShort:['Published','发布'],
  open:['Open','开盘'], high:['High','最高'], low:['Low','最低'],
  volume:['Volume (shares)','成交量（股）'],m1:['1 minute','1分钟'],m5:['5 minutes','5分钟'],
  newsMarker:['News on this candle','此 K 线的新闻'], published:['Published (New York)','发布时间（纽约）'],
  partialCloses:['5-minute chart · IEX · USD · Dots show close-only prices','5 分钟图 · IEX · 美元 · 圆点仅表示收盘价'],
  outsideHours:['Published outside regular trading hours','发布于常规交易时段之外'],
  noMinute:['No bar for this minute in the selected chart range','当前图表范围内没有该分钟的行情'],
  publicationUnknown:['Publication time unavailable','暂无发布时间'],
  dismiss:['Close card','关闭卡片'],newsPreview:['News','新闻'],
  previous:['Previous','上一页'], next:['Next','下一页'], backNews:['Back to news','返回新闻列表'],
  validation_unavailable:['Unable to verify ticker. Please try again.','暂时无法验证股票代码，请重试。'],
  chartScroll:['Scroll horizontally to inspect the chart.','可横向滚动查看图表。'],
  workspace:['Stock workspace','股票工作台'], news:['News alerts','新闻提醒'], status:['API status','API 状态'],
  list:['Watchlist','自选股'], ticker:['Ticker','股票代码'], remove:['Remove','移除'], add:['Add ticker','添加股票'],
  example:['e.g. NVDA','例如 NVDA'], latest:['Latest price','最新价格'], change:['Daily change','当日涨跌'],
  prior:['Prior close unavailable','暂无前一交易日收盘价'], history:['Price history','价格走势'],
  d1:['1 day','1日'], d5:['5 days','5日'], closes:['5-minute candles · IEX · USD','5 分钟 K 线 · IEX · 美元'],
  range:['Trading sessions','交易时段'], loading:['Loading history','正在加载历史行情'], wait:['Loading…','加载中…'],
  empty:['No prices in this range','此时段暂无行情'], none:['Your watchlist is empty','自选股列表为空'],
  ranked:['Newest news first','按新闻时间从新到旧'], noNews:['No matching news yet','暂无相关新闻'],
  positive:['Positive','正面'],negative:['Negative','负面'],pending:['Awaiting Jev','等待 Jev 分析'],
  review:['Analysis needs review','分析待复核'], all:['All watched stocks','全部自选股'],filter:['Filter news','筛选新闻'],
  confidence:['Confidence','置信度'], newAlert:['New classified alert','新的分类提醒'],latestAt:['Last bar','最新行情'],
  seconds:['s','秒'],ago:['ago','前'], never:['No observation','暂无记录'], ok:['Succeeded','成功'],
  failed:['Failed','失败'], services:['Last API or batch result','最近 API 或批处理结果'],workers:['Worker check-in','进程最近签到'],
  market:['Market worker','行情进程'], newsWorker:['News worker','新闻进程'], fresh:['Data age','数据时效'],
  bar_age:['Last completed bar','最近完成的分钟线'],pending_age:['Oldest waiting story','最早待处理新闻'],
  jev_age:['Last successful Jev result','最近成功的 Jev 结果'], queue:['Classification queue','分类队列'],
  done:['Completed','已完成'],processing:['Processing','处理中'],queuePending:['Waiting','等待中'],
  clear:['Queue empty','队列为空'], offline:['Connection lost. Showing last available data.','连接中断，显示最近获取的数据。'],
  forbidden:['Operator access required','仅限运维人员访问'], invalid_symbol:['Enter a valid US ticker','请输入有效的美国股票代码'],
  limit:['Watchlist limit reached','自选股数量已达上限'],error:['Request failed. Try again.','请求失败，请重试。'],
  skip:['Skip to content','跳转至主要内容'], language:['Language','语言'],
  close:['Close (USD)','收盘价（美元）'],table:['Data table','数据表'],plot:['Chart','图表'],time:['New York time','纽约时间'],
  source:['Source article','来源报道'], account:['Account','账户'], desk:['Market desk','行情工作台'],
  'Alpaca market':['Alpaca market','Alpaca 行情'],'Alpaca news':['Alpaca news','Alpaca 新闻'],
  Jev:['Jev','Jev'], Spark:['Spark','Spark'], menu:['Navigation','导航'], emptyPending:['No waiting stories','暂无待处理新闻'],
  select:['Select a ticker','选择股票'], updated:['Updated','更新时间'], manage:['Manage watchlist','管理自选股'],
  unclassified:['Unclassified','尚未分类'], price:['Price','价格'], selected:['Article details','新闻详情'],
  choose:['Select a headline to read its summary and Jev analysis.','选择新闻标题，查看摘要和 Jev 分析。'],
  sentiment:['Sentiment','新闻情感'], allDirections:['All sentiments','全部情感'], reading:['Reading','正在阅读'],
  detailHint:['Select a headline to read it here. The first article is shown by default.',
    '点击新闻标题，在此查看详情。默认显示列表第一条新闻。'],
};
export let language = localStorage.getItem('jev-language') === 'zh' ? 'zh' : 'en';
export function setLanguage(value){language=value;localStorage.setItem('jev-language',value);}
export function t(key){return copy[key][language==='zh'?1:0];}
export function date(value){
  return value ? new Intl.DateTimeFormat(language==='zh'?'zh-CN':'en-US',{
    month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'America/New_York'
  }).format(new Date(value))+' ET' : '—';
}
