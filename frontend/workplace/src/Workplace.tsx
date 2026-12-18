import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useWorkplace, WorkplaceProvider } from './store';
import { useMarketData } from './data';
import {
  aggregateCandles,
  alignNewsToTradingCandle,
  JEV_IMPORTANCE_THRESHOLD,
  LEGACY_IMPORTANCE_THRESHOLD,
  groupImportantNews,
} from './alignment';
import { buildAnalysisContext, buildHistory } from './context';
import { demoAnalysis } from './demo';
import { httpAnalysis } from './api';
import { nyTime, percent, price } from './format';
import { ChartPanel } from './components/ChartPanel';
import { Watchlist } from './components/Watchlist';
import { NewsFeed } from './components/NewsFeed';
import { MarketDataSidebar } from './components/MarketDataSidebar';
import { NewsDetails } from './components/NewsDetails';
import { AssistantPanel } from './components/AssistantPanel';
import { ResearchPanels } from './components/ResearchPanels';
import type { AlignedNewsItem, AnalysisClient, AnalysisMode } from './types';

/** Inject an authenticated server-side analysis adapter; no provider keys enter this app. */
export function Workplace({ analysisClient }: { analysisClient?: AnalysisClient }) {
  const { state, dispatch } = useWorkplace(),
    zh = state.language === 'zh';
  const [demo, setDemo] = useState(() => new URLSearchParams(location.search).get('demo') === '1');
  const data = useMarketData(state.activeTicker, state.span, demo);
  const requestControllers = useRef(
    new Map<string, { ticker: string; demo: boolean; controller: AbortController }>(),
  );
  // Follow-ups belong to the last explicitly opened AI event, not a mutable article selection.
  const activeEvents = useRef(new Map<string, AlignedNewsItem>());
  useEffect(() => {
    activeEvents.current.clear();
  }, [demo]);
  const quote = data.quotes.find((q) => q.symbol === state.activeTicker) || null;
  // Other tickers have only a 1D sparkline until the requested range arrives.
  // Fitting the chart to that preview would keep the 5D view zoomed to one day.
  const cached = data.charts[state.activeTicker];
  const snapshot = cached?.span === state.span ? cached : undefined;
  const candles = useMemo(() => aggregateCandles(snapshot?.candles || []), [snapshot]);
  const news = useMemo(
    () =>
      data.news
        .filter((n) => n.symbols.includes(state.activeTicker))
        .map((n) => alignNewsToTradingCandle(n, candles, data.calendar)),
    [data.news, candles, data.calendar, state.activeTicker],
  );
  const markers = useMemo(
    () => groupImportantNews(news, state.activeTicker),
    [news, state.activeTicker],
  );
  const sparkCharts = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(data.charts).map(([symbol, chart]) => [symbol, chart.candles]),
      ),
    [data.charts],
  );
  const busy = (state.chats[state.activeTicker] || []).some((m) => m.status === 'loading');
  useEffect(() => {
    document.documentElement.dataset.theme = state.theme;
    document.documentElement.lang = zh ? 'zh-CN' : 'en';
    localStorage.setItem('jev-workplace-theme', state.theme);
    localStorage.setItem('jev-workplace-language', state.language);
  }, [state.theme, state.language, zh]);
  useEffect(() => {
    if (
      !data.loading &&
      data.quotes.length &&
      !data.quotes.some((q) => q.symbol === state.activeTicker)
    )
      dispatch({ type: 'ticker', ticker: data.quotes[0].symbol });
  }, [data.loading, data.quotes, state.activeTicker, dispatch]);
  useEffect(() => {
    // Remove the legacy independent News Alerts route from this new workbench.
    const url = new URL(location.href);
    url.hash = 'workplace';
    url.searchParams.set('ticker', state.activeTicker);
    if (demo) url.searchParams.set('demo', '1');
    else url.searchParams.delete('demo');
    history.replaceState(null, '', url);
    for (const [id, request] of requestControllers.current) {
      if (request.demo !== demo) {
        request.controller.abort();
        requestControllers.current.delete(id);
        dispatch({
          type: 'reply',
          ticker: request.ticker,
          id,
          update: {
            status: 'error',
            text: zh
              ? '已切换数据源，分析已取消。'
              : 'Analysis cancelled after switching data sources.',
          },
        });
      }
    }
  }, [state.activeTicker, demo, dispatch, zh]);
  useEffect(
    () => () => {
      requestControllers.current.forEach((r) => r.controller.abort());
    },
    [],
  );
  const send = async (
    question: string,
    event: AlignedNewsItem | null = null,
    mode: AnalysisMode = 'chat',
  ) => {
    if (event && !event.symbols.includes(state.activeTicker)) return;
    if (mode === 'event' && !event) return;
    if (mode === 'event' && event) activeEvents.current.set(state.activeTicker, event);
    dispatch({ type: 'assistant', open: true });
    if (event && mode === 'event') dispatch({ type: 'select', id: event.id });
    const context = buildAnalysisContext(
      state.activeTicker,
      question,
      event,
      candles,
      quote,
      snapshot?.priorCloses || {},
      state.visibleWindow,
      mode,
      // An Ask AI card starts a fresh line of inquiry; follow-ups carry the conversation.
      mode === 'chat'
        ? buildHistory(state.chats[state.activeTicker] || [], event?.id, state.activeTicker)
        : [],
    );
    const ticker = state.activeTicker,
      id = crypto.randomUUID(),
      controller = new AbortController();
    dispatch({
      type: 'message',
      ticker,
      message: {
        id: crypto.randomUUID(),
        event_id: event?.id ?? null,
        ticker,
        role: 'user',
        text: question,
        status: 'ready',
        context,
        story:
          mode === 'event' && event
            ? {
                title: event.title,
                publisher: event.publisher,
                published_at: event.published_at,
                aggregator: event.aggregator,
                original_publisher: event.original_publisher,
                source_verified: event.source_verified,
              }
            : undefined,
      },
    });
    dispatch({
      type: 'message',
      ticker,
      message: {
        id,
        event_id: event?.id ?? null,
        ticker,
        role: 'assistant',
        text: zh ? '正在结合新闻与行情分析…' : 'Reviewing the attached news and price context…',
        status: 'loading',
      },
    });
    requestControllers.current.set(id, { ticker, demo, controller });
    try {
      const result = await (analysisClient || (demo ? demoAnalysis : httpAnalysis)).analyze(
        context,
        controller.signal,
      );
      if (!controller.signal.aborted)
        dispatch({
          type: 'reply',
          ticker,
          id,
          update: {
            text: result.text,
            provenance: result.provenance,
            card: result.card,
            reaction: result.reaction,
            signals: result.signals,
            status: 'ready',
          },
        });
    } catch (error) {
      if (!controller.signal.aborted)
        dispatch({
          type: 'reply',
          ticker,
          id,
          update: {
            status: 'error',
            text: zh
              ? 'AI 分析服务尚未连接或暂时不可用。新闻与行情上下文已准备好，可稍后重试。'
              : 'AI analysis is not connected or is temporarily unavailable. Your news and market context is ready; try again when the service is available.',
          },
        });
    } finally {
      requestControllers.current.delete(id);
    }
  };
  const ask = (n: AlignedNewsItem) =>
    void send(
      zh
        ? '解读这条新闻与 ' + state.activeTicker + ' 价格反应的关系'
        : 'Explain how this story relates to the ' + state.activeTicker + ' price reaction',
      n,
      'event',
    );
  const stop = () => {
    for (const [id, request] of requestControllers.current) {
      if (request.ticker !== state.activeTicker) continue;
      request.controller.abort();
      requestControllers.current.delete(id);
      dispatch({
        type: 'reply',
        ticker: request.ticker,
        id,
        update: { status: 'error', text: zh ? '已停止生成。' : 'Generation stopped.' },
      });
    }
  };
  /** Re-ask the question that produced this answer, with the same mode and story. */
  const retry = (answerId: string) => {
    const thread = state.chats[state.activeTicker] || [];
    const index = thread.findIndex((m) => m.id === answerId);
    const asked = thread
      .slice(0, index)
      .reverse()
      .find((m) => m.role === 'user' && m.context);
    if (!asked?.context) return;
    const story = asked.context.news
      ? news.find((n) => n.id === asked.context!.news!.id) || null
      : null;
    if (asked.context.mode === 'event' && !story) return;
    void send(asked.text, story, asked.context.mode);
  };
  return (
    <div className="workplace-shell">
      <header className="app-header">
        <a className="brand" href="#workplace" aria-label="JevMarket Workplace">
          <span className="brand-icon">J</span>
          <strong>
            JevMarket<small>WORKPLACE</small>
          </strong>
        </a>
        <nav aria-label={zh ? '主导航' : 'Main navigation'}>
          <a href="#workplace" aria-current="page">
            {zh ? '投研工作台' : 'Workplace'}
          </a>
        </nav>
        <div className="header-right">
          <span className={'mode-badge ' + (demo ? 'demo' : 'live')}>
            <span className="status-dot" />
            {demo ? (zh ? '演示数据' : 'DEMO DATA') : zh ? '行情接口' : 'LIVE API'}
          </span>
          <button onClick={() => setDemo((v) => !v)}>
            {demo ? (zh ? '连接行情' : 'Use live data') : zh ? '演示模式' : 'Demo'}
          </button>
          <button onClick={() => dispatch({ type: 'language' })} aria-label="Switch language">
            {zh ? 'EN' : '中文'}
          </button>
          <button onClick={() => dispatch({ type: 'theme' })} aria-label="Toggle theme">
            {state.theme === 'light' ? '☾' : '☀'}
          </button>
        </div>
      </header>
      <div className="workplace-layout">
        <Watchlist
          quotes={data.quotes}
          charts={sparkCharts}
          onSearch={data.searchStocks}
          onAdd={data.addStock}
          demo={demo}
        />
        <main
          className="center-column"
          id="main"
          style={
            {
              '--news-height': (state.newsOpen ? state.newsHeight : 58) + 'px',
            } as CSSProperties
          }
        >
          <section className="instrument-header">
            <div>
              <span className="eyebrow">{zh ? '当前研究标的' : 'ACTIVE RESEARCH'}</span>
              <div className="flex items-baseline gap-3">
                <h2>{state.activeTicker}</h2>
                <span>{quote?.name}</span>
              </div>
            </div>
            <div className="instrument-price tabular-nums">
              <strong>{price(quote?.price)}</strong>
              <span
                className={
                  quote?.changePercent !== null && (quote?.changePercent ?? 0) < 0
                    ? 'negative'
                    : 'positive'
                }
              >
                {percent(quote?.changePercent)}
              </span>
              <small>{nyTime(quote?.updatedAt ?? null)}</small>
            </div>
          </section>
          {data.error && (
            <p className="data-notice" role="alert">
              {zh
                ? '暂时无法加载行情，可切换演示模式查看工作台。'
                : 'Market data is unavailable. Try demo mode to explore the workplace.'}
            </p>
          )}
          {!demo && !data.calendarAvailable && !data.loading && (
            <p className="data-notice">
              {zh
                ? '交易日历未连接，盘前盘后新闻等待时间映射。'
                : 'Trading calendar unavailable. Off-session news is awaiting alignment.'}
            </p>
          )}
          <div className="research-stage">
            <div className={'chart-workspace ' + (state.marketOpen ? 'market-expanded' : '')}>
              <ChartPanel
                candles={candles}
                markers={markers}
                news={news}
                priorCloses={snapshot?.priorCloses || {}}
                loading={data.loading || quote?.state === 'loading'}
              />
              <MarketDataSidebar candles={candles} />
            </div>
            <NewsFeed news={news} onAsk={ask} />
          </div>
          <footer className="workspace-status">
            <span>
              <span className="status-dot" />
              {data.loading
                ? zh
                  ? '同步中'
                  : 'Syncing'
                : zh
                  ? '视图已同步'
                  : 'Views synchronized'}
            </span>
            <span>
              {markers.length} {zh ? '重要事件节点' : 'important event nodes'} · Jev ≥
              {JEV_IMPORTANCE_THRESHOLD} · Gemini ≥{LEGACY_IMPORTANCE_THRESHOLD}
            </span>
          </footer>
        </main>
        <ResearchPanels
          details={<NewsDetails news={news} markers={markers} onAsk={ask} />}
          assistant={
            <AssistantPanel
              onSend={(q) =>
                void send(q, activeEvents.current.get(state.activeTicker) || null, 'chat')
              }
              onStop={stop}
              onRetry={retry}
              busy={busy}
            />
          }
        />
      </div>
    </div>
  );
}
export function App() {
  return (
    <WorkplaceProvider>
      <Workplace />
    </WorkplaceProvider>
  );
}
