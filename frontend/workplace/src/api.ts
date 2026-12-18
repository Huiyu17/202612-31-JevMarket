import { mergeCandles } from './alignment';
import { seconds } from './format';
import { config } from './attribution';
import type {
  AnalysisClient,
  AnalysisResult,
  EventCard,
  CandleData,
  ChartSnapshot,
  NewsItem,
  StockTicker,
  TradingSession,
  StockSearchResult,
} from './types';

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
  ) {
    super(code + ' (' + status + ')');
  }
}

export async function jsonRequest<T>(
  path: string,
  signal: AbortSignal,
  init: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(
      typeof body.error === 'string' ? body.error : 'request_failed',
      response.status,
    );
  }
  return response.json() as Promise<T>;
}
interface QuoteResponse {
  quotes: {
    symbol: string;
    name?: string;
    state?: StockTicker['state'];
    price: number | null;
    change: number | null;
    at: string | null;
  }[];
}
export async function loadQuotes(signal: AbortSignal): Promise<StockTicker[]> {
  const result = await jsonRequest<QuoteResponse>('/api/quotes', signal);
  return result.quotes.map((q) => ({
    symbol: q.symbol,
    name: q.name || q.symbol,
    state: q.state,
    price: q.price,
    changePercent: q.change,
    previousClose: q.price !== null && q.change !== null ? q.price / (1 + q.change / 100) : null,
    updatedAt: q.at ? seconds(q.at) : null,
  }));
}
interface ChartResponse {
  rows: unknown[][];
  version: number | null;
  sessions: string[];
  reset: boolean;
  prior_closes?: Record<string, number | null>;
}
export async function loadChart(
  ticker: string,
  span: '1D' | '5D',
  signal: AbortSignal,
  previous?: ChartSnapshot,
): Promise<ChartSnapshot> {
  const query = new URLSearchParams({ symbol: ticker, range: span, format: 'candles' });
  if (previous?.version !== undefined && previous.version !== null)
    query.set('after', String(previous.version));
  const result = await jsonRequest<ChartResponse>('/api/chart?' + query, signal);
  const incoming: CandleData[] = result.rows
    .map((row) => {
      const time = seconds(String(row[0]));
      if (row.length === 3)
        return {
          time,
          endTime: time + 60,
          session: String(row[2]),
          open: null,
          high: null,
          low: null,
          close: Number(row[1]),
          volume: null,
        };
      return {
        time,
        endTime: time + 60,
        session: String(row[6]),
        open: row[1] === null ? null : Number(row[1]),
        high: row[2] === null ? null : Number(row[2]),
        low: row[3] === null ? null : Number(row[3]),
        close: Number(row[4]),
        volume: row[5] === null ? null : Number(row[5]),
      };
    })
    .filter((b) => Number.isFinite(b.time) && Number.isFinite(b.close));
  return {
    span,
    candles: mergeCandles(previous?.candles || [], incoming, result.reset, result.sessions),
    version: result.version,
    priorCloses: result.prior_closes || {},
  };
}
interface NewsResponse {
  items: Record<string, unknown>[];
  cursor: number;
  more: boolean;
}
/** Drain cursor pages and keep retractions/revisions consistent. Unknown importance stays null. */
export async function loadNews(
  signal: AbortSignal,
  previous: NewsItem[] = [],
  cursor?: number,
): Promise<{ items: NewsItem[]; cursor: number }> {
  const items = new Map(previous.map((n) => [n.id, n]));
  let after = cursor;
  for (let pages = 0; pages < 100; pages++) {
    let page: NewsResponse;
    try {
      page = await jsonRequest<NewsResponse>(
        '/api/news' + (after === undefined ? '' : '?after=' + after),
        signal,
      );
    } catch (error) {
      if (after !== undefined && error instanceof ApiError && error.code === 'cursor') {
        after = undefined;
        items.clear();
        continue;
      }
      throw error;
    }
    if (after === undefined) items.clear();
    for (const raw of page.items) {
      const id = String(raw.story);
      const symbols = Array.isArray(raw.symbols) ? raw.symbols.map(String) : [];
      if (!symbols.length) {
        items.delete(id);
        continue;
      }
      const score = raw.importance_score;
      items.set(id, {
        id,
        revision: String(raw.revision || ''),
        symbols,
        title: String(raw.title || ''),
        summary: typeof raw.summary === 'string' ? raw.summary : '',
        publisher:
          typeof raw.publisher === 'string' && raw.publisher.trim() ? raw.publisher.trim() : null,
        url: typeof raw.url === 'string' ? raw.url : null,
        aggregator: typeof raw.aggregator === 'string' ? raw.aggregator : null,
        original_publisher:
          typeof raw.original_publisher === 'string' ? raw.original_publisher : null,
        source_verified: raw.source_verified === true,
        published_at:
          typeof raw.published_at === 'string' && Number.isFinite(seconds(raw.published_at))
            ? seconds(raw.published_at)
            : null,
        updated_at: seconds(String(raw.at)),
        status: raw.status === 'done' ? 'done' : raw.status === 'review' ? 'review' : 'pending',
        polarity:
          raw.polarity === 'positive' || raw.polarity === 'negative' || raw.polarity === 'neutral'
            ? raw.polarity
            : null,
        confidence: typeof raw.confidence === 'number' ? raw.confidence : null,
        importance_score:
          typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 100
            ? score
            : null,
        importance_model: typeof raw.importance_model === 'string' ? raw.importance_model : null,
        llm_summary: typeof raw.llm_summary === 'string' ? raw.llm_summary : null,
      });
    }
    after = page.cursor;
    if (!page.more) return { items: [...items.values()], cursor: page.cursor };
  }
  throw new Error('News catch-up exceeded its page limit');
}
export async function loadCalendar(signal: AbortSignal): Promise<TradingSession[]> {
  const result = await jsonRequest<{ sessions: TradingSession[] }>('/api/calendar', signal);
  return result.sessions.filter(
    (s) => Number.isFinite(s.open) && Number.isFinite(s.close) && s.close > s.open,
  );
}
const VERDICTS = [
    'aligned',
    'unclear',
    'diverged',
    'insufficient_data',
    'no_clear_reaction',
    'low_confidence',
  ],
  LEVELS = Object.keys(config.labels).filter((key) => key !== 'aligned' && key !== 'unclear');
/** A malformed card falls back to the plain-text answer rather than drawing half a card. */
export function isCard(value: unknown): value is EventCard {
  const c = value as EventCard | null;
  return (
    !!c &&
    typeof c.synthesis === 'string' &&
    typeof c.event === 'string' &&
    (c.mechanism === undefined || typeof c.mechanism === 'string') &&
    (c.caveat === undefined || typeof c.caveat === 'string') &&
    typeof c.reaction === 'string' &&
    VERDICTS.includes(c.consistency?.verdict) &&
    typeof c.consistency?.explanation === 'string' &&
    Array.isArray(c.confounders) &&
    LEVELS.includes(c.strength?.level) &&
    typeof c.strength?.reason === 'string' &&
    Array.isArray(c.watch)
  );
}
/** Server owns authentication, provider secrets, model selection, metering and evidence retrieval. */
export const httpAnalysis: AnalysisClient = {
  async analyze(context, signal) {
    const result = await jsonRequest<Omit<AnalysisResult, 'provenance'>>(
      '/api/assistant/analyze',
      signal,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Jev-Action': 'analyze' },
        body: JSON.stringify(context),
      },
    );
    if (typeof result.text !== 'string' || !result.text.trim())
      throw new Error('The analysis service returned no answer');
    return {
      text: result.text,
      provenance: 'provider',
      card: isCard(result.card) ? result.card : undefined,
      reaction: result.reaction || undefined,
      signals: result.signals || undefined,
      promptVersion: result.promptVersion,
      degraded: result.degraded,
      cited_fields: result.cited_fields,
      answer_markdown: result.answer_markdown,
    };
  },
};

export async function searchStocks(
  query: string,
  signal: AbortSignal,
): Promise<StockSearchResult[]> {
  const result = await jsonRequest<{ items: StockSearchResult[] }>(
    '/api/assets/search?' + new URLSearchParams({ q: query }),
    signal,
  );
  return result.items;
}
export async function addWatchlistStock(symbol: string, signal: AbortSignal): Promise<void> {
  const normalized = symbol.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]{0,8}(?:[.\-][A-Z0-9]{1,3})?$/.test(normalized))
    throw new ApiError('invalid_symbol', 400);
  await jsonRequest('/api/watchlist/' + encodeURIComponent(normalized), signal, {
    method: 'PUT',
    headers: { 'X-Jev-Action': 'watchlist' },
  });
}
