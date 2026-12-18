/** UTC epoch seconds everywhere; convert to New York time only for display. */
export type UnixSeconds = number;
export interface StockTicker {
  symbol: string;
  name: string;
  price: number | null;
  changePercent: number | null;
  previousClose: number | null;
  updatedAt: UnixSeconds | null;
  state?: 'ready' | 'loading' | 'empty';
}
export interface CandleData {
  time: UnixSeconds;
  endTime: UnixSeconds;
  session: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number;
  volume: number | null;
}
/** Calendar comes from the exchange/provider: includes early closes; excludes holidays. */
export interface TradingSession {
  date: string;
  open: UnixSeconds;
  close: UnixSeconds;
}
export interface NewsItem {
  id: string;
  revision: string;
  symbols: string[];
  title: string;
  summary: string;
  publisher: string | null;
  url: string | null;
  aggregator?: string | null;
  original_publisher?: string | null;
  source_verified?: boolean;
  published_at: UnixSeconds | null;
  updated_at: UnixSeconds;
  status: 'done' | 'pending' | 'review';
  polarity: 'positive' | 'negative' | 'neutral' | null;
  confidence: number | null;
  /** Null means unscored. Confidence must NEVER substitute for importance. */
  importance_score: number | null;
  importance_model?: string | null;
  llm_summary: string | null;
}
export type AlignmentReason =
  | 'same-candle'
  | 'next-session'
  | 'next-available-candle'
  | 'missing-minute'
  | 'awaiting-candle'
  | 'calendar-required'
  | 'invalid-publication';
export interface AlignedNewsItem extends NewsItem {
  aligned_at: UnixSeconds | null;
  alignment: AlignmentReason;
  reflected_session: string | null;
}
export interface VisibleWindow {
  from: UnixSeconds;
  to: UnixSeconds;
}
export interface ChartSnapshot {
  span: '1D' | '5D';
  candles: CandleData[];
  version: number | null;
  priorCloses: Record<string, number | null>;
}
export interface ChartMarker {
  time: UnixSeconds;
  items: AlignedNewsItem[];
}
/** event = Ask AI on a story (structured card); chat = free-form question with a financial lens. */
export type AnalysisMode = 'event' | 'chat';
export interface HistoryTurn {
  role: 'user' | 'assistant';
  text: string;
  event_id?: string | null;
  ticker?: string;
}
export interface AnalysisContext {
  event_id?: string | null;
  mode: AnalysisMode;
  history: HistoryTurn[];
  ticker: string;
  asOf: string;
  question: string;
  news: Pick<
    AlignedNewsItem,
    'id' | 'revision' | 'title' | 'summary' | 'llm_summary' | 'published_at' | 'aligned_at'
  > | null;
  market: {
    latest: StockTicker | null;
    candle: CandleData | null;
    previousSessionClose: number | null;
    changePercent: number | null;
  };
  visibleWindow: VisibleWindow | null;
}
export type ConsistencyVerdict =
  'aligned' | 'unclear' | 'diverged' | 'insufficient_data' | 'no_clear_reaction' | 'low_confidence';
/** Server-computed price path after publication. Percentages; null = not yet available. */
export interface Reaction {
  timing: 'same_session' | 'next_session' | null;
  baseline: number | null;
  session: string | null;
  missing_reason?: Record<string, string | null>;
  r_5m: number | null;
  r_30m: number | null;
  r_session: number | null;
  session_complete: boolean;
  range_30m_pct: number | null;
  vol_ratio_30m: number | null;
}
/** The story signals the server gave the model, echoed so the reader can check them. */
export interface Signals {
  publisher: string | null;
  published_at: string | null;
  url: string | null;
  polarity: 'positive' | 'negative' | null;
  confidence: number | null;
  importance: number | null;
  aggregator?: string | null;
  original_publisher?: string | null;
  source_verified?: boolean;
  evidence_scope?: 'headline' | 'source_summary';
}
export interface EventCard {
  attribution_explanation?: string;
  synthesis: string;
  event: string;
  /** Optional for cards returned by pre-v3 servers. */
  mechanism?: string;
  caveat?: string;
  reaction: string;
  consistency: { verdict: ConsistencyVerdict; explanation: string };
  confounders: string[];
  strength: {
    level:
      | 'strong'
      | 'moderate'
      | 'medium'
      | 'weak'
      | 'diverged'
      | 'insufficient_data'
      | 'no_clear_reaction'
      | 'low_confidence';
    reason: string;
  };
  watch: string[];
}
export interface AnalysisResult {
  text: string;
  provenance: 'provider' | 'demo';
  card?: EventCard;
  reaction?: Reaction;
  signals?: Signals;
  promptVersion?: string;
  degraded?: boolean;
  cited_fields?: string[];
  answer_markdown?: string;
}
export interface AnalysisClient {
  analyze(context: AnalysisContext, signal: AbortSignal): Promise<AnalysisResult>;
}
export interface ChatMessage {
  id: string;
  event_id?: string | null;
  ticker?: string;
  role: 'user' | 'assistant';
  text: string;
  status: 'ready' | 'loading' | 'error';
  context?: AnalysisContext;
  provenance?: 'provider' | 'demo';
  card?: EventCard;
  reaction?: Reaction;
  signals?: Signals;
  /** Shown above an Ask AI request: the story the card is about. */
  story?: {
    title: string;
    publisher: string | null;
    published_at: number | null;
    aggregator?: string | null;
    original_publisher?: string | null;
    source_verified?: boolean;
  };
}

export interface StockSearchResult {
  symbol: string;
  name: string;
  exchange: string;
}
