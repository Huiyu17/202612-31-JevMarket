import { sourceLabel, term } from '../attribution';
import { useEffect, useRef } from 'react';
import { useWorkplace } from '../store';
import { nyTime, newsTime } from '../format';
import { sourceUrl } from '../news';
import { NewsSentiment } from './NewsSentiment';
import type { AlignedNewsItem, ChartMarker } from '../types';

/** Reading layout: title and source summary first, followed by metadata and three metrics. */
export function NewsDetails({
  news,
  markers,
  onAsk,
}: {
  news: AlignedNewsItem[];
  markers: ChartMarker[];
  onAsk: (n: AlignedNewsItem) => void;
}) {
  const { state, dispatch } = useWorkplace(),
    zh = state.language === 'zh';
  const story = news.find((n) => n.id === state.selectedNewsId);
  const aiSummary = story?.llm_summary?.trim();
  const articleUrl = sourceUrl(story?.url ?? null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [story?.id]);
  const group =
    markers.find((m) => m.items.some((n) => n.id === story?.id))?.items || (story ? [story] : []);
  const index = group.findIndex((n) => n.id === story?.id);
  const outside =
    story?.alignment === 'next-session' || story?.alignment === 'next-available-candle';
  const confidence =
    story?.status === 'done' &&
    story.polarity !== null &&
    story.confidence !== null &&
    Number.isFinite(story.confidence) &&
    story.confidence >= 0.5 &&
    story.confidence <= 1
      ? (story.confidence * 100).toFixed(1) + '%'
      : '—';
  return (
    <section
      id="news-details-panel"
      className="story-panel panel"
      aria-label={zh ? '新闻详情' : 'News details'}
    >
      <div className="section-heading">
        <h2>{zh ? '文章详情' : 'Article details'}</h2>
        {story && (
          <button
            aria-label={zh ? '关闭新闻详情' : 'Close news details'}
            onClick={() => dispatch({ type: 'select', id: null })}
          >
            ×
          </button>
        )}
      </div>
      {story ? (
        <>
          {group.length > 1 && (
            <div className="story-navigation">
              <span>
                {zh ? '同一K线的新闻' : 'Stories on this candle'} · {index + 1}/{group.length}
              </span>
              <button
                aria-label={zh ? '上一条新闻' : 'Previous story'}
                disabled={index === 0}
                onClick={() => dispatch({ type: 'select', id: group[index - 1].id })}
              >
                ‹
              </button>
              <button
                aria-label={zh ? '下一条新闻' : 'Next story'}
                disabled={index === group.length - 1}
                onClick={() => dispatch({ type: 'select', id: group[index + 1].id })}
              >
                ›
              </button>
            </div>
          )}
          <div className="story-content" ref={content} data-testid="news-details-content">
            <p className="story-intro">
              {zh ? '选择新闻标题，在此阅读详细内容。' : 'Select a headline to read it here.'}
            </p>
            <h3>{story.title}</h3>
            <div className="story-text">
              <h4>{zh ? '来源摘要' : 'Source summary'}</h4>
              <p>
                {story.summary.trim()
                  ? story.summary
                  : zh
                    ? '该来源未提供摘要'
                    : 'This source did not provide a summary.'}
              </p>
            </div>
            <p className="story-context">
              {story.symbols.join(' · ')} · {zh ? '最后修订' : 'Updated'} ·{' '}
              {newsTime(story.updated_at, zh, true)}
            </p>
            <p className="story-publication">
              {zh ? '发布时间（纽约）' : 'Published (New York)'} ·{' '}
              {newsTime(story.published_at, zh, true)}
              {outside
                ? ' · ' +
                  (zh ? '发布于常规交易时段之外' : 'Published outside regular trading hours')
                : ''}
            </p>
            {outside && (
              <p className="story-reflected reflected">
                {zh ? '映射至 ' : 'Reflected on '}
                {nyTime(story.aligned_at)}{' '}
                {story.alignment === 'next-session' ? (zh ? '开盘' : 'Open') : ''}
              </p>
            )}
            {story.aligned_at === null && (
              <p className="alignment-note">
                {story.alignment === 'missing-minute'
                  ? zh
                    ? '该分钟行情缺失'
                    : 'No candle for the publication minute'
                  : zh
                    ? '等待可用交易时点'
                    : 'Awaiting a valid trading candle'}
              </p>
            )}
            <p className="story-publisher">{sourceLabel(story, zh)}</p>
            <dl className="story-metrics story-facts">
              <div className="story-tags">
                <dt>{zh ? '情绪倾向' : 'Sentiment'}</dt>
                <dd>
                  <NewsSentiment news={story} zh={zh} showConfidence={false} />
                </dd>
              </div>
              <div>
                <dt>Jev · Confidence</dt>
                <dd>{confidence}</dd>
              </div>
              <div>
                <dt title={term('significance_help', zh)}>
                  {story.importance_model?.startsWith('jev-')
                    ? 'Jev · '
                    : story.importance_model?.startsWith('gemini-')
                      ? 'Gemini · '
                      : ''}
                  {zh ? '重要性评分' : 'Importance score'}
                </dt>
                <dd className="importance-value">
                  {story.importance_score === null ? (
                    zh ? (
                      '待评分'
                    ) : (
                      'Unscored'
                    )
                  ) : (
                    <>
                      {story.importance_score}
                      <small>/100</small>
                    </>
                  )}
                </dd>
              </div>
            </dl>
            {aiSummary && aiSummary !== story.summary.trim() && (
              <div className="story-text">
                <h4>{zh ? 'AI 摘要' : 'AI summary'}</h4>
                <p>{aiSummary}</p>
              </div>
            )}
          </div>
          <div className="story-actions">
            {articleUrl ? (
              <a
                className="source-link"
                href={articleUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {zh
                  ? '前往 ' + (story.original_publisher || '链接网站') + ' 阅读全文 ↗'
                  : 'Read full article at ' + (story.original_publisher || 'linked website') + ' ↗'}
              </a>
            ) : (
              <p className="source-unavailable">
                {zh ? '来源未提供可用的原文链接' : 'No source article link available'}
              </p>
            )}
            <button className="ask-primary" onClick={() => onAsk(story)}>
              ✦ {zh ? 'AI深度解读' : 'Ask AI · Deep analysis'} <span aria-hidden="true">↗</span>
            </button>
          </div>
        </>
      ) : (
        <div className="story-placeholder">
          <h3>{zh ? '选择一条新闻' : 'Select a headline'}</h3>
          <p>
            {zh
              ? '点击图表新闻节点或下方新闻标题，在此阅读完整摘要。'
              : 'Select a chart marker or a headline below to read its complete summary here.'}
          </p>
        </div>
      )}
    </section>
  );
}
