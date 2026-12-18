import { inWindow } from './alignment';
import type { AlignedNewsItem, NewsItem, VisibleWindow } from './types';

export const WEAK_SENTIMENT_THRESHOLD = 0.55;
export function sentimentDisplay(
  news: NewsItem,
  zh: boolean,
  showConfidence = true,
): { tone: string; text: string } {
  if (news.status !== 'done' || news.polarity === null)
    return {
      tone: 'neutral',
      text:
        news.status === 'review'
          ? zh
            ? '分析中 · 待复核'
            : 'Awaiting review'
          : zh
            ? '分析中'
            : 'Analyzing',
    };
  const valid =
    news.confidence !== null &&
    Number.isFinite(news.confidence) &&
    news.confidence >= 0.5 &&
    news.confidence <= 1;
  if (!valid) return { tone: 'neutral', text: zh ? '倾向待确认' : 'Sentiment unconfirmed' };
  const weak = news.confidence! < WEAK_SENTIMENT_THRESHOLD;
  const label = weak
    ? zh
      ? '倾向不明显'
      : 'No clear tendency'
    : news.polarity === 'positive'
      ? zh
        ? '看多 / 利好'
        : 'Positive'
      : news.polarity === 'negative'
        ? zh
          ? '看空 / 利空'
          : 'Negative'
        : zh
          ? '中性'
          : 'Neutral';
  return {
    tone: weak || news.polarity === 'neutral' ? 'neutral' : news.polarity,
    text: label + (showConfidence ? ' (' + (news.confidence! * 100).toFixed(1) + '%)' : ''),
  };
}

/** Only absolute web links. Missing/malformed links never become clickable placeholders. */
export function sourceUrl(value: string | null): string | null {
  if (!value || /[\u0000-\u0020\u007f]/.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export const isNewsUpdated = (news: NewsItem) =>
  news.published_at !== null &&
  Number.isFinite(news.updated_at) &&
  news.updated_at > news.published_at;

/** List controls do not change the fixed chart-marker threshold or story selection. */
export function filterNews(
  news: readonly AlignedNewsItem[],
  options: {
    order: 'asc' | 'desc';
    minimum: number | null;
    window: VisibleWindow | null;
    sentiment?: 'all' | 'positive' | 'negative' | 'neutral' | 'pending';
  },
): AlignedNewsItem[] {
  return news
    .filter(
      (n) =>
        (!options.sentiment ||
          options.sentiment === 'all' ||
          (n.status !== 'done' || n.polarity === null
            ? 'pending'
            : sentimentDisplay(n, false).tone) === options.sentiment) &&
        (options.minimum === null ||
          (n.importance_score !== null &&
            Number.isFinite(n.importance_score) &&
            n.importance_score >= options.minimum)) &&
        (!options.window || (n.aligned_at !== null && inWindow(n.aligned_at, options.window))),
    )
    .sort((a, b) => {
      // Unknown original publication times stay last in either direction.
      if (a.published_at === null || b.published_at === null)
        return a.published_at === b.published_at
          ? a.id.localeCompare(b.id)
          : a.published_at === null
            ? 1
            : -1;
      return (
        (options.order === 'asc' ? 1 : -1) * (a.published_at - b.published_at) ||
        a.id.localeCompare(b.id)
      );
    });
}
