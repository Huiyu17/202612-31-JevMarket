import type {
  AlignedNewsItem,
  AnalysisContext,
  AnalysisMode,
  CandleData,
  ChatMessage,
  HistoryTurn,
  StockTicker,
  VisibleWindow,
} from './types';
import { config } from './attribution';
const HISTORY_MESSAGES = config.history_messages,
  HISTORY_CHARS = config.history_chars,
  TURN_CHARS = config.turn_chars;
/** One line per card so follow-ups can say "that divergence" without resending the whole card. */
export function cardSummary(m: ChatMessage): string {
  if (!m.card) return m.text;
  const c = m.card;
  return (
    'Event card: ' +
    c.synthesis.slice(0, 450) +
    ' ' +
    c.event.slice(0, 200) +
    (c.mechanism ? ' Possible transmission: ' + c.mechanism.slice(0, 180) : '') +
    (c.caveat ? ' Boundary: ' + c.caveat.slice(0, 180) : '') +
    ' Consistency: ' +
    c.consistency.verdict +
    ' (' +
    c.consistency.explanation.slice(0, 200) +
    ') Strength: ' +
    c.strength.level +
    '.'
  );
}
/** Latest finished turns for this ticker, newest kept first when trimming, within the server's bounds. */
export function buildHistory(
  messages: ChatMessage[],
  eventId?: string | null,
  ticker?: string,
): HistoryTurn[] {
  const turns: HistoryTurn[] = [];
  let total = 0;
  for (const m of [...messages].reverse()) {
    if (!eventId || m.event_id !== eventId || m.ticker !== ticker) continue;
    if (m.status !== 'ready' || turns.length === HISTORY_MESSAGES) continue;
    const text = cardSummary(m).trim().slice(0, TURN_CHARS);
    if (!text || total + text.length > HISTORY_CHARS) break;
    total += text.length;
    turns.unshift({ role: m.role, text, event_id: eventId, ticker });
  }
  return turns;
}
/** Snapshot the event and its corresponding candle at send time; never read mutable selection later. */
export function buildAnalysisContext(
  ticker: string,
  question: string,
  news: AlignedNewsItem | null,
  candles: CandleData[],
  quote: StockTicker | null,
  priorCloses: Record<string, number | null>,
  visibleWindow: VisibleWindow | null,
  mode: AnalysisMode = news ? 'event' : 'chat',
  history: HistoryTurn[] = [],
): AnalysisContext {
  // The chart reports candle opens. The API includes every minute through the supplied end.
  const lastVisible = visibleWindow
    ? candles.find((b) => b.time === visibleWindow.to)
    : candles.at(-1);
  const candle = (news ? candles.find((b) => b.time === news.aligned_at) : lastVisible) || null;
  const prior = candle ? (priorCloses[candle.session] ?? null) : null;
  return {
    event_id: news?.id ?? null,
    mode,
    history: news ? history.filter((t) => t.event_id === news.id && t.ticker === ticker) : [],
    ticker,
    asOf: new Date().toISOString(),
    question,
    news: news
      ? {
          id: news.id,
          revision: news.revision,
          title: news.title,
          summary: news.summary,
          llm_summary: news.llm_summary,
          published_at: news.published_at,
          aligned_at: news.aligned_at,
        }
      : null,
    market: {
      latest: quote,
      candle,
      previousSessionClose: prior,
      changePercent: candle && prior ? (candle.close / prior - 1) * 100 : null,
    },
    visibleWindow:
      visibleWindow && lastVisible
        ? { ...visibleWindow, to: lastVisible.endTime - 1 }
        : visibleWindow,
  };
}
