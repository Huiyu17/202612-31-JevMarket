import { sourceLabel, term } from '../attribution';
import { useEffect, useRef, useState } from 'react';
import { useWorkplace } from '../store';
import { inWindow } from '../alignment';
import { newsTime } from '../format';
import { NewsSentiment } from './NewsSentiment';
import { filterNews, isNewsUpdated, sentimentDisplay } from '../news';
import type { AlignedNewsItem } from '../types';
export function NewsFeed({
  news,
  onAsk,
}: {
  news: AlignedNewsItem[];
  onAsk: (news: AlignedNewsItem) => void;
}) {
  const { state, dispatch } = useWorkplace(),
    zh = state.language === 'zh';
  const list = useRef<HTMLDivElement>(null),
    [onlyVisible, setOnlyVisible] = useState(false);
  const [order, setOrder] = useState<'desc' | 'asc'>('desc'),
    [minimum, setMinimum] = useState('');
  const [sentiment, setSentiment] = useState<
    'all' | 'positive' | 'negative' | 'neutral' | 'pending'
  >('all');
  const drag = useRef<{ y: number; height: number } | null>(null);
  const visible = filterNews(news, {
    order,
    sentiment,
    minimum: minimum === '' ? null : Number(minimum),
    window: onlyVisible ? state.visibleWindow : null,
  });
  const resize = (height: number, element: HTMLElement) => {
    const available =
      (element.closest('.research-stage')?.getBoundingClientRect().height || 800) - 330;
    dispatch({ type: 'height', height: Math.min(height, Math.max(160, available)) });
  };
  useEffect(() => {
    if (state.hoverSource !== 'chart' || !state.hoveredNewsId || !list.current) return;
    const element = [...list.current.querySelectorAll<HTMLElement>('[data-news-id]')].find(
      (el) => el.dataset.newsId === state.hoveredNewsId,
    );
    if (!element) return;
    const bounds = list.current.getBoundingClientRect(),
      rect = element.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom)
      list.current.scrollTo({
        top: list.current.scrollTop + rect.top - bounds.top - 12,
        behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth',
      });
  }, [state.hoveredNewsId, state.hoverSource, minimum, order, sentiment]);
  return (
    <section
      className={'news-panel panel ' + (!state.newsOpen ? 'collapsed' : '')}
      aria-label={zh ? '关联新闻' : 'Related news'}
    >
      {state.newsOpen && (
        <div
          className="news-resize"
          role="separator"
          tabIndex={0}
          aria-label={zh ? '调整新闻列表高度' : 'Resize news list'}
          aria-orientation="horizontal"
          aria-valuenow={state.newsHeight}
          aria-valuemin={160}
          aria-valuemax={480}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.closest('.research-stage')?.classList.add('is-resizing');
            drag.current = { y: e.clientY, height: state.newsHeight };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (drag.current)
              resize(drag.current.height + drag.current.y - e.clientY, e.currentTarget);
          }}
          onPointerUp={(e) => {
            drag.current = null;
            e.currentTarget.closest('.research-stage')?.classList.remove('is-resizing');
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onLostPointerCapture={(e) => {
            drag.current = null;
            e.currentTarget.closest('.research-stage')?.classList.remove('is-resizing');
          }}
          onPointerCancel={(e) => {
            drag.current = null;
            e.currentTarget.closest('.research-stage')?.classList.remove('is-resizing');
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              resize(state.newsHeight + (e.key === 'ArrowUp' ? 20 : -20), e.currentTarget);
            }
          }}
        >
          <span />
        </div>
      )}
      <div className="section-heading">
        <div>
          <span className="eyebrow">{zh ? '关联新闻' : 'RELATED NEWS'}</span>
          <h2>
            {state.activeTicker} {zh ? '新闻列表' : 'news flow'}
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <span className="count">
            {visible.length}/{news.length}
          </span>
          <button
            aria-expanded={state.newsOpen}
            aria-controls="news-feed-body"
            aria-label={
              state.newsOpen
                ? zh
                  ? '收起新闻列表'
                  : 'Collapse news list'
                : zh
                  ? '展开新闻列表'
                  : 'Expand news list'
            }
            onClick={() => dispatch({ type: 'news-panel', open: !state.newsOpen })}
          >
            {state.newsOpen ? '⌄' : '⌃'}
          </button>
        </div>
      </div>
      <div id="news-feed-body" className="news-feed-body" hidden={!state.newsOpen}>
        <div className="news-controls">
          <label>
            {zh ? '情绪' : 'Sentiment'}
            <select
              aria-label={zh ? '情绪筛选' : 'Sentiment filter'}
              value={sentiment}
              onChange={(e) => setSentiment(e.target.value as typeof sentiment)}
            >
              <option value="all">{zh ? '全部情绪' : 'All sentiments'}</option>
              <option value="positive">{zh ? '利好' : 'Positive'}</option>
              <option value="negative">{zh ? '利空' : 'Negative'}</option>
              <option value="neutral">{zh ? '倾向不明显 / 中性' : 'Unclear / Neutral'}</option>
              <option value="pending">{zh ? '分析中 / 待复核' : 'Analyzing / Review'}</option>
            </select>
          </label>
          <label>
            {zh ? '时间排序' : 'Time order'}
            <select
              aria-label={zh ? '时间排序' : 'Time order'}
              value={order}
              onChange={(e) => setOrder(e.target.value as 'asc' | 'desc')}
            >
              <option value="desc">{zh ? '最新优先' : 'Newest first'}</option>
              <option value="asc">{zh ? '最早优先' : 'Oldest first'}</option>
            </select>
          </label>
          <label>
            {zh ? '重要性评分 ≥' : 'Importance score ≥'}
            <input
              type="number"
              min="0"
              max="100"
              step="1"
              placeholder={zh ? '全部' : 'All'}
              aria-label={zh ? '最低重要性评分' : 'Minimum importance score'}
              value={minimum}
              onChange={(e) =>
                setMinimum(
                  e.target.value === ''
                    ? ''
                    : String(Math.max(0, Math.min(100, Number(e.target.value)))),
                )
              }
            />
          </label>
          <button aria-pressed={onlyVisible} onClick={() => setOnlyVisible((v) => !v)}>
            {zh ? '仅看图表区间' : 'In chart window'}
          </button>
        </div>
        <div className="news-list" ref={list} data-testid="news-list">
          {visible.map((n) => {
            const within = inWindow(n.aligned_at, state.visibleWindow);
            return (
              <article
                key={n.id}
                data-news-id={n.id}
                className={
                  'news-card tone-' +
                  sentimentDisplay(n, zh).tone +
                  ' ' +
                  (state.hoveredNewsId === n.id ? 'highlighted ' : '') +
                  (state.selectedNewsId === n.id ? 'opened ' : '') +
                  (!within ? 'outside-window' : '')
                }
                onMouseEnter={() => dispatch({ type: 'hover', id: n.id, source: 'feed' })}
                onMouseLeave={() => dispatch({ type: 'hover', id: null, source: null })}
              >
                <div className="news-card-meta">
                  <div className="news-source-meta">
                    <span
                      className="news-symbols"
                      aria-label={zh ? '关联自选股' : 'Matched watchlist symbols'}
                    >
                      {n.symbols.map((symbol) => (
                        <span key={symbol}>{symbol}</span>
                      ))}
                    </span>
                    <time>{newsTime(n.published_at, zh)}</time>
                    <span className="news-publisher">{sourceLabel(n, zh)}</span>
                    {isNewsUpdated(n) && (
                      <span className="updated-badge" title={newsTime(n.updated_at, zh, true)}>
                        {zh ? '已更新' : 'Updated'}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  className="news-title"
                  onFocus={() => dispatch({ type: 'hover', id: n.id, source: 'feed' })}
                  onBlur={() => dispatch({ type: 'hover', id: null, source: null })}
                  onClick={() => dispatch({ type: 'select', id: n.id })}
                >
                  {n.title}
                </button>
                <div className="news-card-bottom">
                  <NewsSentiment news={n} zh={zh} />
                  {state.selectedNewsId === n.id && (
                    <span className="reading-indicator">{zh ? '阅读中' : 'Reading'}</span>
                  )}
                  <span
                    className="card-importance"
                    title={term('significance_help', zh)}
                    aria-label={zh ? '重要性评分' : 'Importance score'}
                  >
                    {zh ? '重要性' : 'Importance'}{' '}
                    <b>
                      {n.importance_score === null
                        ? zh
                          ? '待评分'
                          : 'Unscored'
                        : n.importance_score + '/100'}
                    </b>
                  </span>
                  <button className="ask-link" onClick={() => onAsk(n)}>
                    ✦ {zh ? 'AI深度解读' : 'Ask AI'}
                  </button>
                </div>
              </article>
            );
          })}
          {!visible.length && (
            <div className="empty-state">
              {zh ? '当前区间没有相关新闻' : 'No related news in this window'}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
