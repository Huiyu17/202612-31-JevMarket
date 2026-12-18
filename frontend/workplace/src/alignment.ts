import type {
  AlignedNewsItem,
  CandleData,
  ChartMarker,
  NewsItem,
  TradingSession,
  VisibleWindow,
} from './types';

export const JEV_IMPORTANCE_THRESHOLD = 71;
export const LEGACY_IMPORTANCE_THRESHOLD = 75;

/**
 * Align against an authoritative calendar AND candles actually received.
 * A half-open bar [time,endTime) owns its exact opening boundary.
 * Missing intraday minutes never masquerade as a market closure.
 */
export function alignNewsToTradingCandle(
  news: NewsItem,
  candles: readonly CandleData[],
  calendar: readonly TradingSession[],
): AlignedNewsItem {
  const result: AlignedNewsItem = {
    ...news,
    aligned_at: null,
    alignment: 'invalid-publication',
    reflected_session: null,
  };
  const stamp = news.published_at;
  if (stamp === null || !Number.isFinite(stamp)) return result;
  const bars = [...candles].sort((a, b) => a.time - b.time);
  const sessions = [...calendar].sort((a, b) => a.open - b.open);
  // An existing bar provides positive evidence even when the calendar API is unavailable.
  const exact = bars.find((b) => b.time <= stamp && stamp < b.endTime);
  if (exact)
    return {
      ...result,
      aligned_at: exact.time,
      alignment: 'same-candle',
      reflected_session: exact.session,
    };
  if (!sessions.length || stamp < sessions[0].open)
    return { ...result, alignment: 'calendar-required' };
  const current = sessions.find((s) => s.open <= stamp && stamp < s.close);
  if (current) return { ...result, alignment: 'missing-minute', reflected_session: current.date };
  // Lower bound: next scheduled opening. Calendar UTC instants handle DST and early closes.
  let lo = 0,
    hi = sessions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sessions[mid].open < stamp) lo = mid + 1;
    else hi = mid;
  }
  const next = sessions[lo];
  if (!next) return { ...result, alignment: 'awaiting-candle' };
  const first = bars.find(
    (b) => b.time >= next.open && b.time < next.close && b.session === next.date,
  );
  if (!first) return { ...result, alignment: 'awaiting-candle', reflected_session: next.date };
  return {
    ...result,
    aligned_at: first.time,
    reflected_session: next.date,
    alignment: first.time === next.open ? 'next-session' : 'next-available-candle',
  };
}

export function groupImportantNews(
  news: readonly AlignedNewsItem[],
  ticker: string,
  threshold?: number,
): ChartMarker[] {
  const groups = new Map<number, AlignedNewsItem[]>();
  for (const item of news) {
    const minimum =
      threshold ??
      (item.importance_model?.startsWith('jev-')
        ? JEV_IMPORTANCE_THRESHOLD
        : LEGACY_IMPORTANCE_THRESHOLD);
    if (
      !item.symbols.includes(ticker) ||
      item.status !== 'done' ||
      item.polarity === null ||
      item.aligned_at === null ||
      item.importance_score === null ||
      !Number.isFinite(item.importance_score) ||
      item.importance_score < minimum ||
      item.importance_score > 100
    )
      continue;
    const items = groups.get(item.aligned_at) || [];
    items.push(item);
    groups.set(item.aligned_at, items);
  }
  return [...groups]
    .sort(([a], [b]) => a - b)
    .map(([time, items]) => ({
      time,
      items: items.sort(
        (a, b) => (b.published_at ?? 0) - (a.published_at ?? 0) || a.id.localeCompare(b.id),
      ),
    }));
}
export const inWindow = (time: number | null, window: VisibleWindow | null) =>
  !window || (time !== null && time >= window.from && time <= window.to);

export function mergeCandles(
  previous: CandleData[],
  incoming: CandleData[],
  reset: boolean,
  sessions: string[],
): CandleData[] {
  const merged = new Map((reset ? [] : previous).map((b) => [b.time, b]));
  incoming.forEach((b) => merged.set(b.time, b));
  return [...merged.values()]
    .filter((b) => sessions.includes(b.session))
    .sort((a, b) => a.time - b.time);
}

/** Aggregate source minutes without bridging a missing minute or a session boundary. */
export function aggregateCandles(candles: readonly CandleData[], interval = 300): CandleData[] {
  const result: CandleData[] = [];
  for (const bar of [...candles].sort((a, b) => a.time - b.time)) {
    const last = result.at(-1);
    if (
      last &&
      last.session === bar.session &&
      last.endTime === bar.time &&
      Math.floor(last.time / interval) === Math.floor(bar.time / interval)
    ) {
      last.high = last.high === null || bar.high === null ? null : Math.max(last.high, bar.high);
      last.low = last.low === null || bar.low === null ? null : Math.min(last.low, bar.low);
      last.close = bar.close;
      last.endTime = bar.endTime;
      last.volume = last.volume === null || bar.volume === null ? null : last.volume + bar.volume;
    } else result.push({ ...bar });
  }
  return result;
}
