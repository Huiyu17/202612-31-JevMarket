import { percent, newsTime } from '../format';
import type { EventCard as Card, Reaction, Signals } from '../types';
import { label, sourceLabel } from '../attribution';

function Tile({ label, value, ratio }: { label: string; value: number | null; ratio?: boolean }) {
  const tone = ratio || value === null ? '' : value > 0 ? ' up' : value < 0 ? ' down' : '';
  return (
    <div className={'reaction-tile' + tone}>
      <span>{label}</span>
      <b>{value === null ? '—' : ratio ? value.toFixed(1) + '×' : percent(value)}</b>
    </div>
  );
}

/** Source and model signals stay separate from the generated interpretation. */
function SignalStrip({
  signals,
  reaction,
  zh,
}: {
  signals: Signals;
  reaction?: Reaction;
  zh: boolean;
}) {
  const published = signals.published_at ? Date.parse(signals.published_at) / 1000 : null;
  const uncertain = signals.confidence !== null && signals.confidence < 0.55;
  const tone = uncertain
    ? ''
    : signals.polarity === 'positive'
      ? ' up'
      : signals.polarity === 'negative'
        ? ' down'
        : '';
  return (
    <div className="event-tags" aria-label={zh ? '分析所用信号' : 'Signals used'}>
      <span>{sourceLabel(signals, zh)}</span>
      {published !== null && Number.isFinite(published) && <span>{newsTime(published, zh)}</span>}
      {reaction?.timing && (
        <span>
          {reaction.timing === 'next_session'
            ? zh
              ? '非交易时段发布 · 自下一交易时段观察'
              : 'Outside session · observed from next session'
            : zh
              ? '交易时段内发布'
              : 'Published during session'}
        </span>
      )}
      <span className={'signal' + tone}>
        {signals.polarity === null || signals.confidence === null
          ? zh
            ? '情绪：暂无'
            : 'Sentiment: n/a'
          : (uncertain
              ? zh
                ? '倾向不明显 '
                : 'No clear tendency '
              : signals.polarity === 'positive'
                ? zh
                  ? '正面 '
                  : 'Positive '
                : zh
                  ? '负面 '
                  : 'Negative ') +
            (signals.confidence * 100).toFixed(1) +
            '%'}
      </span>
      <span>
        {zh ? '重要性 ' : 'Importance '}
        {signals.importance === null ? '—' : signals.importance + '/100'}
      </span>
      {signals.evidence_scope && (
        <span className="evidence-scope">
          {signals.evidence_scope === 'headline'
            ? zh
              ? '仅标题证据 · 未读正文'
              : 'Headline only · body not read'
            : zh
              ? '标题 + 来源摘要 · 非全文'
              : 'Headline + source summary · not full text'}
        </span>
      )}
      {signals.url && (
        <a href={signals.url} target="_blank" rel="noopener noreferrer">
          {zh ? '原文 ↗' : 'Source ↗'}
        </a>
      )}
    </div>
  );
}

/** Conclusion first; facts, hypotheses and measured returns each have their own place. */
export function EventCard({
  card,
  reaction,
  signals,
  zh,
  onCopy,
  onRetry,
}: {
  card: Card;
  reaction?: Reaction;
  signals?: Signals;
  zh: boolean;
  onCopy: () => void;
  onRetry: () => void;
}) {
  const verdict = card.consistency.verdict;
  return (
    <article className="event-card" aria-label={zh ? '新闻深度解读' : 'News deep analysis'}>
      <section className="synthesis">
        <h4>
          {zh ? '核心结论' : 'Core conclusion'}
          <span className={'strength-badge ' + card.strength.level}>
            {zh ? '归因证据：' : 'Attribution: '}
            {label(card.strength.level, zh)}
          </span>
        </h4>
        <p>{card.synthesis}</p>
        <small className="strength-reason">{card.strength.reason}</small>
      </section>
      {signals && <SignalStrip signals={signals} reaction={reaction} zh={zh} />}
      <section className="event-interpretation">
        <h4>{zh ? '一、事件解读' : '1 · Event interpretation'}</h4>
        <span className="evidence-label">{zh ? '报道内容' : 'Reported event'}</span>
        <p>{card.event}</p>
        {card.mechanism && (
          <div className="transmission">
            <span className="evidence-label">
              {zh ? '潜在影响路径 · 待验证' : 'Possible transmission · hypothesis'}
            </span>
            <p>{card.mechanism}</p>
          </div>
        )}
      </section>
      <section>
        <h4>{zh ? '二、市场反应' : '2 · Market evidence'}</h4>
        {reaction ? (
          <>
            <div className="reaction-grid">
              <Tile label={zh ? '5 分钟' : '5 min'} value={reaction.r_5m} />
              <Tile label={zh ? '30 分钟' : '30 min'} value={reaction.r_30m} />
              <Tile
                label={
                  reaction.session_complete
                    ? zh
                      ? '收盘'
                      : 'Close'
                    : zh
                      ? '时段截至目前'
                      : 'Session so far'
                }
                value={reaction.r_session}
              />
              <Tile
                label={zh ? '相对成交活跃度' : 'Relative activity'}
                value={reaction.vol_ratio_30m}
                ratio
              />
            </div>
            <small className="measurement-note">
              {zh
                ? '服务端计算 · 共用事件前基准价 · IEX 相对成交活跃度不代表净资金流'
                : 'Server-calculated · shared pre-event baseline · relative IEX activity is not net flow'}
            </small>
          </>
        ) : null}
        <p>{card.reaction}</p>
      </section>
      <section className={'consistency ' + verdict}>
        <h4>
          {zh ? '三、新闻与价格的关联' : '3 · Event–price cross-check'}
          <span className="verdict">{label(verdict, zh)}</span>
        </h4>
        <p>{card.consistency.explanation}</p>
        <div className="concurrent-news">
          <span className="evidence-label">
            {zh ? '同窗口其他报道' : 'Other retrieved headlines'}
          </span>
          {card.confounders.length ? (
            <ul>
              {card.confounders.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : (
            <p className="quiet">
              {zh
                ? '本次分析未列出其他候选报道；不代表不存在其他驱动因素。'
                : 'No alternative headlines listed in this analysis; other market drivers may still exist.'}
            </p>
          )}
        </div>
        {card.attribution_explanation && <p>{card.attribution_explanation}</p>}
      </section>
      <section className="analysis-boundary">
        <h4>{zh ? '四、分析边界与风险' : '4 · Limits and risks'}</h4>
        <p>
          {card.caveat ||
            (zh
              ? '方向一致或时间接近，均不足以证明新闻导致价格变化。'
              : 'Direction or timing alone cannot establish that this news caused the move.')}
        </p>
      </section>
      <section>
        <h4>{zh ? '五、后续观察' : '5 · What to verify next'}</h4>
        <ul>
          {card.watch.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      </section>
      <footer>
        <span>{zh ? '研究辅助 · 非投资建议' : 'Research support · not investment advice'}</span>
        <button type="button" onClick={onCopy}>
          {zh ? '复制' : 'Copy'}
        </button>
        <button type="button" onClick={onRetry}>
          {zh ? '重新生成' : 'Regenerate'}
        </button>
      </footer>
    </article>
  );
}
