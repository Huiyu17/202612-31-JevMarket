import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  addWatchlistStock,
  loadCalendar,
  loadChart,
  loadNews,
  loadQuotes,
  searchStocks as searchLiveStocks,
} from './api';
import {
  demoCalendar,
  demoCharts,
  demoNews,
  demoQuotes,
  demoQuotesAll,
  demoStockCatalog,
} from './demo';
import type {
  ChartSnapshot,
  NewsItem,
  StockSearchResult,
  StockTicker,
  TradingSession,
} from './types';

export interface WorkplaceData {
  mode: 'live' | 'demo';
  quotes: StockTicker[];
  charts: Record<string, ChartSnapshot>;
  news: NewsItem[];
  calendar: TradingSession[];
  loading: boolean;
  error: string | null;
  calendarAvailable: boolean;
}
export interface WatchlistActions {
  searchStocks(query: string, signal: AbortSignal): Promise<StockSearchResult[]>;
  addStock(stock: StockSearchResult, signal: AbortSignal): Promise<void>;
}
const DEMO_MEMBERSHIP_KEY = 'jev-workplace-demo-watchlist-v1';
function initialDemoSymbols(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(DEMO_MEMBERSHIP_KEY) || 'null');
    if (Array.isArray(stored)) {
      const symbols = [
        ...new Set(
          stored.filter(
            (s): s is string =>
              typeof s === 'string' && demoStockCatalog.some((asset) => asset.symbol === s),
          ),
        ),
      ];
      if (symbols.length) return symbols;
    }
  } catch {
    /* A broken local preference must not break the workspace. */
  }
  return demoQuotes.map((q) => q.symbol);
}
export function useMarketData(
  ticker: string,
  span: '1D' | '5D',
  demo: boolean,
): WorkplaceData & WatchlistActions {
  const [data, setData] = useState<WorkplaceData>({
    mode: 'live',
    quotes: [],
    charts: {},
    news: [],
    calendar: [],
    loading: true,
    error: null,
    calendarAvailable: false,
  });
  const [demoSymbols, setDemoSymbols] = useState(initialDemoSymbols),
    [refresh, setRefresh] = useState(0);
  const mode = useRef(demo);
  mode.current = demo;
  const cache = useRef<Record<string, ChartSnapshot>>({}),
    names = useRef(new Map<string, string>());
  const newsCache = useRef<NewsItem[]>([]),
    cursor = useRef<number | undefined>(undefined),
    membership = useRef('');
  const pollController = useRef<AbortController | null>(null),
    quotesRef = useRef<StockTicker[]>([]);
  const demoData = useMemo<WorkplaceData>(() => {
    const quotes = demoSymbols
      .map((symbol) => demoQuotesAll.find((q) => q.symbol === symbol))
      .filter((q): q is StockTicker => !!q);
    const charts = Object.fromEntries(
      quotes.map((q) => [
        q.symbol,
        {
          span,
          candles: demoCharts[q.symbol].filter((b) => span === '5D' || b.session === '2026-11-23'),
          version: 1,
          priorCloses: {
            '2026-11-20': demoCharts[q.symbol][0].open,
            '2026-11-23': q.previousClose,
          },
        },
      ]),
    );
    return {
      mode: 'demo',
      quotes,
      charts,
      news: demoNews,
      calendar: demoCalendar,
      loading: false,
      error: null,
      calendarAvailable: true,
    };
  }, [demoSymbols, span]);
  useEffect(() => {
    try {
      localStorage.setItem(DEMO_MEMBERSHIP_KEY, JSON.stringify(demoSymbols));
    } catch {
      /* Storage can be disabled. */
    }
  }, [demoSymbols]);
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    pollController.current = controller;
    let timer: ReturnType<typeof setTimeout> | undefined,
      running = false;
    setData((d) => ({ ...d, loading: true, error: null }));
    const poll = async () => {
      if (running || document.hidden || controller.signal.aborted) return;
      running = true;
      try {
        const quotes = (await loadQuotes(controller.signal)).map((q) => ({
          ...q,
          name: names.current.get(q.symbol) || q.name,
        }));
        const nextMembership = quotes
          .map((q) => q.symbol)
          .sort()
          .join(',');
        // New membership must receive its complete historical news, not only later cursor deltas.
        if (nextMembership !== membership.current) {
          newsCache.current = [];
          cursor.current = undefined;
          membership.current = nextMembership;
        }
        const [newsResult, calendarResult] = await Promise.all([
          loadNews(controller.signal, newsCache.current, cursor.current),
          loadCalendar(controller.signal)
            .then((s) => ({ sessions: s, ok: true }))
            .catch(() => ({ sessions: [], ok: false })),
        ]);
        const charts: Record<string, ChartSnapshot> = {};
        let next = 0;
        const symbols = [ticker, ...quotes.map((q) => q.symbol).filter((s) => s !== ticker)];
        await Promise.all(
          Array.from({ length: Math.min(4, symbols.length) }, async () => {
            while (next < symbols.length) {
              const symbol = symbols[next++],
                range = symbol === ticker ? span : '1D',
                key = symbol + '/' + range;
              if (!quotes.some((q) => q.symbol === symbol)) continue;
              const chart = await loadChart(symbol, range, controller.signal, cache.current[key]);
              if (controller.signal.aborted) return;
              cache.current[key] = chart;
              charts[symbol] = chart;
            }
          }),
        );
        if (controller.signal.aborted) return;
        newsCache.current = newsResult.items;
        cursor.current = newsResult.cursor;
        setData({
          mode: 'live',
          quotes,
          charts,
          news: newsResult.items,
          calendar: calendarResult.sessions,
          calendarAvailable: calendarResult.ok,
          loading: false,
          error: null,
        });
      } catch (error) {
        if (!controller.signal.aborted)
          setData((d) => ({ ...d, loading: false, error: String(error) }));
      } finally {
        running = false;
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(poll, 15000);
      }
    };
    const visibility = () => {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', visibility);
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [ticker, span, demo, refresh]);
  const searchStocks = useCallback(
    async (query: string, signal: AbortSignal) => {
      if (demo) {
        const needle = query.trim().toLocaleLowerCase();
        return demoStockCatalog.filter(
          (stock) =>
            stock.symbol.toLowerCase().includes(needle) ||
            stock.name.toLowerCase().includes(needle),
        );
      }
      const results = await searchLiveStocks(query, signal);
      if (!signal.aborted) results.forEach((stock) => names.current.set(stock.symbol, stock.name));
      return results;
    },
    [demo],
  );
  const addStock = useCallback(
    async (stock: StockSearchResult, signal: AbortSignal) => {
      const symbol = stock.symbol.trim().toUpperCase();
      if (quotesRef.current.some((q) => q.symbol === symbol)) return;
      if (demo) {
        if (!demoStockCatalog.some((asset) => asset.symbol === symbol))
          throw new ApiError('demo_symbol_unavailable', 400);
        setDemoSymbols((previous) =>
          previous.includes(symbol) ? previous : [...previous, symbol],
        );
        return;
      }
      await addWatchlistStock(symbol, signal);
      if (signal.aborted || mode.current !== demo) return;
      names.current.set(symbol, stock.name);
      pollController.current?.abort();
      try {
        const quotes = (await loadQuotes(signal)).map((q) => ({
          ...q,
          name: names.current.get(q.symbol) || q.name,
        }));
        if (signal.aborted || mode.current !== demo) return;
        membership.current = '';
        newsCache.current = [];
        cursor.current = undefined;
        setData((d) => ({ ...d, quotes, loading: true, error: null }));
      } finally {
        if (!signal.aborted && mode.current === demo) setRefresh((value) => value + 1);
      }
    },
    [demo],
  );
  const visible = demo ? demoData : data;
  quotesRef.current = visible.quotes;
  return { ...visible, searchStocks, addStock };
}
