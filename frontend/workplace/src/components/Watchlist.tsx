import { useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../api';
import { useWorkplace } from '../store';
import { percent, price } from '../format';
import type { CandleData, StockTicker, StockSearchResult } from '../types';
export function Sparkline({ bars, baseline }: { bars: CandleData[]; baseline: number | null }) {
  const id = useId().replace(/:/g, '');
  if (bars.length < 2) return <span className="spark-empty">—</span>;
  const lastSession = bars.at(-1)!.session,
    points = bars.filter((b) => b.session === lastSession);
  const values = points.map((b) => b.close),
    lo = Math.min(...values),
    hi = Math.max(...values),
    spread = hi - lo || 1;
  const path = values
    .map(
      (v, i) =>
        (i ? 'L' : 'M') +
        ((i / Math.max(1, values.length - 1)) * 88).toFixed(1) +
        ',' +
        (25 - ((v - lo) / spread) * 21).toFixed(1),
    )
    .join(' ');
  const up = values.at(-1)! >= (baseline ?? values[0]),
    color = up ? '#10B981' : '#EF4444';
  return (
    <svg
      viewBox="0 0 88 30"
      className="sparkline"
      aria-label={up ? 'Rising price sparkline' : 'Falling price sparkline'}
      role="img"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity=".20" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={path + ' L88,30 L0,30 Z'} fill={'url(#' + id + ')'} />
      <path
        d={path}
        stroke={color}
        strokeWidth="1.5"
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export function Watchlist({
  quotes,
  charts,
  onSearch,
  onAdd,
  demo,
}: {
  quotes: StockTicker[];
  charts: Record<string, CandleData[]>;
  demo: boolean;
  onSearch(query: string, signal: AbortSignal): Promise<StockSearchResult[]>;
  onAdd(stock: StockSearchResult, signal: AbortSignal): Promise<void>;
}) {
  const { state, dispatch } = useWorkplace(),
    zh = state.language === 'zh';
  const [query, setQuery] = useState(''),
    [results, setResults] = useState<StockSearchResult[]>([]),
    [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState(false),
    [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null),
    resultBox = useRef<HTMLDivElement>(null),
    addition = useRef<AbortController | null>(null);
  const queryId = useId(),
    needle = query.trim().toLowerCase();
  const watched = new Set(quotes.map((q) => q.symbol));
  const filtered = quotes.filter(
    (q) =>
      !needle || q.symbol.toLowerCase().includes(needle) || q.name.toLowerCase().includes(needle),
  );
  const exact = query.trim().toUpperCase();
  const fallback =
    !demo && !results.length && /^[A-Z][A-Z0-9]{0,8}(?:[.\-][A-Z0-9]{1,3})?$/.test(exact)
      ? { symbol: exact, name: exact, exchange: '' }
      : null;
  const choices = results.length ? results : fallback ? [fallback] : [];
  useEffect(() => {
    const controller = new AbortController();
    if (!query.trim()) {
      setResults([]);
      setSearching(false);
      setSearchError(false);
      return;
    }
    setResults([]);
    setSearching(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      onSearch(query.trim(), controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) {
            setResults(items);
            setSearching(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearchError(true);
            setSearching(false);
          }
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, onSearch]);
  useEffect(() => {
    setPending(null);
    setNotice(null);
    return () => addition.current?.abort();
  }, [onAdd]);
  const choose = async (stock: StockSearchResult) => {
    if (pending) return;
    if (watched.has(stock.symbol)) {
      dispatch({ type: 'ticker', ticker: stock.symbol });
      setQuery('');
      return;
    }
    const controller = new AbortController();
    addition.current = controller;
    setPending(stock.symbol);
    setNotice(null);
    try {
      await onAdd(stock, controller.signal);
      if (controller.signal.aborted) return;
      dispatch({ type: 'ticker', ticker: stock.symbol });
      setQuery('');
      setNotice({
        error: false,
        text:
          (zh ? '已添加 ' : 'Added ') +
          stock.symbol +
          (demo ? (zh ? '（演示自选）' : ' to demo watchlist') : ''),
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.code : '';
      const text =
        code === 'invalid_symbol'
          ? zh
            ? '未找到有效的美股代码，请检查后重试。'
            : 'Enter a valid active US stock ticker.'
          : code === 'limit'
            ? zh
              ? '自选股已达到数量上限。'
              : 'Your watchlist limit has been reached.'
            : code === 'validation_unavailable'
              ? zh
                ? '行情服务暂时不可用，请稍后重试。'
                : 'The market provider is temporarily unavailable. Try again shortly.'
              : code === 'demo_symbol_unavailable'
                ? zh
                  ? '演示目录不包含该股票，请切换实时数据。'
                  : 'This stock is not in the demo catalog. Switch to live data.'
                : zh
                  ? '添加失败，请重试。'
                  : 'Unable to add this stock. Please retry.';
      setNotice({ error: true, text });
    } finally {
      if (!controller.signal.aborted) setPending(null);
    }
  };
  return (
    <aside className="watchlist panel" aria-label={zh ? '自选股' : 'Watchlist'}>
      <div className="watch-heading">
        <span className="eyebrow">{zh ? '自选股' : 'WATCHLIST'}</span>
        <span className="count">{quotes.length}</span>
      </div>
      <p className="watch-hint">
        {zh ? '切换股票，所有视图同步' : 'One ticker. Every view in sync.'}
      </p>
      <div className="watch-search">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            if (!searching && choices[0]) void choose(choices[0]);
          }}
        >
          <span aria-hidden="true" className="search-symbol">
            ⌕
          </span>
          <input
            ref={input}
            type="search"
            aria-label={zh ? '搜索股票' : 'Search stocks'}
            placeholder={zh ? '搜索代码或公司' : 'Search symbol or company'}
            maxLength={64}
            autoComplete="off"
            value={query}
            disabled={pending !== null}
            aria-controls={needle ? queryId : undefined}
            onChange={(e) => {
              setQuery(e.target.value);
              setNotice(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('');
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                resultBox.current?.querySelector<HTMLButtonElement>('.stock-result')?.focus();
              }
            }}
          />
          <button
            type="submit"
            aria-label={zh ? '添加股票' : 'Add stock'}
            disabled={!choices.length || searching || pending !== null}
          >
            {pending ? '…' : '＋'}
          </button>
        </form>
        {needle && (
          <div
            ref={resultBox}
            id={queryId}
            className="stock-results"
            role="region"
            aria-label={zh ? '股票搜索结果' : 'Stock search results'}
          >
            {searching && <p role="status">{zh ? '搜索中…' : 'Searching…'}</p>}
            {searchError && (
              <p role="status">
                {zh
                  ? '搜索暂不可用，可输入股票代码直接添加。'
                  : 'Search is unavailable. You can still add an exact ticker.'}
              </p>
            )}
            {!searching &&
              choices.map((stock, index) => (
                <button
                  key={stock.symbol}
                  type="button"
                  className="stock-result"
                  disabled={pending !== null}
                  aria-label={(watched.has(stock.symbol) ? 'Select ' : 'Add ') + stock.symbol}
                  onClick={() => void choose(stock)}
                  onKeyDown={(e) => {
                    const buttons =
                      resultBox.current?.querySelectorAll<HTMLButtonElement>('.stock-result');
                    if (e.key === 'Escape') {
                      setQuery('');
                      input.current?.focus();
                    }
                    if (buttons && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                      e.preventDefault();
                      buttons[
                        (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
                      ]?.focus();
                    }
                  }}
                >
                  <span>
                    <strong>{stock.symbol}</strong>
                    <small>
                      {stock.name}
                      {stock.exchange ? ' · ' + stock.exchange : ''}
                    </small>
                  </span>
                  <span className="stock-result-action">
                    {watched.has(stock.symbol)
                      ? zh
                        ? '已添加'
                        : 'Added'
                      : zh
                        ? '＋ 添加'
                        : '+ Add'}
                  </span>
                </button>
              ))}
            {!searching && !choices.length && !searchError && (
              <p>
                {demo
                  ? zh
                    ? '演示目录无匹配，可试 TSLA 或 META。'
                    : 'No demo match. Try TSLA or META.'
                  : zh
                    ? '未找到匹配股票。'
                    : 'No matching stocks.'}
              </p>
            )}
          </div>
        )}
      </div>
      {notice && (
        <p
          className={'watch-notice ' + (notice.error ? 'error' : '')}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.text}
        </p>
      )}
      <div className="watch-items">
        {filtered.map((q) => (
          <button
            key={q.symbol}
            className={'watch-row ' + (state.activeTicker === q.symbol ? 'selected' : '')}
            aria-pressed={state.activeTicker === q.symbol}
            onClick={() => dispatch({ type: 'ticker', ticker: q.symbol })}
            aria-label={'Select ' + q.symbol}
          >
            <span className="watch-symbol">
              <strong>{q.symbol}</strong>
              <small>{q.name}</small>
            </span>
            <Sparkline bars={charts[q.symbol] || []} baseline={q.previousClose} />
            <span className="watch-price tabular-nums">
              <strong>{price(q.price)}</strong>
              <small
                className={
                  q.changePercent !== null && q.changePercent < 0 ? 'negative' : 'positive'
                }
              >
                {percent(q.changePercent)}
              </small>
            </span>
          </button>
        ))}
        {!filtered.length && quotes.length > 0 && (
          <p className="watch-empty">{zh ? '自选列表无匹配' : 'No watchlist matches'}</p>
        )}
      </div>
      <div className="watch-footer">
        <span className="status-dot" />
        {zh ? '美股 · 纽约时间' : 'US equities · New York time'}
        <p>{zh ? '绿色上涨 · 红色下跌' : 'Green up · Red down'}</p>
      </div>
    </aside>
  );
}
