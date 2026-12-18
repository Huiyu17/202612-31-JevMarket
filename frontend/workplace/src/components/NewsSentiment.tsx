import { sentimentDisplay } from '../news';
import type { NewsItem } from '../types';

/** Presentation-only uncertainty: never rewrites the provider's polarity or probability. */
export function NewsSentiment({
  news,
  zh,
  showConfidence = true,
}: {
  news: NewsItem;
  zh: boolean;
  showConfidence?: boolean;
}) {
  const display = sentimentDisplay(news, zh, showConfidence);
  return (
    <span className={'news-sentiment ' + display.tone} data-testid="news-sentiment">
      {display.text}
    </span>
  );
}
