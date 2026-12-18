import { useEffect, useRef, useState } from 'react';
import { useWorkplace } from '../store';
import { newsTime } from '../format';
import { parseMarkdown, type Inline } from '../markdown';
import { EventCard } from './EventCard';
import { sourceLabel, term } from '../attribution';
import type { ChatMessage } from '../types';

function Parts({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.bold ? <strong key={i}>{p.text}</strong> : <span key={i}>{p.text}</span>,
      )}
    </>
  );
}
/** Model text is rendered as React text nodes only; no HTML from the model reaches the page. */
function Answer({ text }: { text: string }) {
  return (
    <div className="answer">
      {parseMarkdown(text).map((b, i) =>
        b.kind === 'p' ? (
          <p key={i}>
            <Parts parts={b.parts} />
          </p>
        ) : b.kind === 'ul' ? (
          <ul key={i}>
            {b.items.map((item, j) => (
              <li key={j}>
                <Parts parts={item} />
              </li>
            ))}
          </ul>
        ) : (
          <ol key={i}>
            {b.items.map((item, j) => (
              <li key={j}>
                <Parts parts={item} />
              </li>
            ))}
          </ol>
        ),
      )}
    </div>
  );
}
function followUps(m: ChatMessage | undefined, zh: boolean): string[] {
  if (!m?.card || m.status !== 'ready') return [];
  const why =
    m.card.consistency.verdict === 'diverged'
      ? zh
        ? '为什么会背离？'
        : 'Why did price and sentiment diverge?'
      : zh
        ? '这条消息通过什么路径影响估值？'
        : 'How does this story transmit to valuation?';
  return [
    why,
    zh ? '同时段还有哪些新闻？' : 'What else was published around then?',
    zh ? '什么数据会推翻这个判断？' : 'What data would overturn this view?',
  ];
}
async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* clipboard can be unavailable in embedded or insecure contexts */
  }
}
export function AssistantPanel({
  onSend,
  onStop,
  onRetry,
  busy,
}: {
  onSend: (question: string) => void;
  onStop?: () => void;
  onRetry?: (answerId: string) => void;
  busy: boolean;
}) {
  const { state, dispatch } = useWorkplace(),
    zh = state.language === 'zh';
  const [draft, setDraft] = useState(''),
    bottom = useRef<HTMLDivElement>(null);
  const messages = state.chats[state.activeTicker] || [];
  useEffect(() => {
    setDraft('');
  }, [state.activeTicker]);
  useEffect(() => {
    if (messages.length) bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [messages.length, busy]);
  return (
    <section
      id="ai-assistant-panel"
      className={'assistant-panel panel ' + (!state.assistantOpen ? 'collapsed' : '')}
      aria-label={zh ? 'AI投研助手' : 'AI research assistant'}
    >
      <div className="section-heading">
        <div>
          <span className="eyebrow">JEV COPILOT</span>
          <h2>✦ {zh ? 'AI 投研助手' : 'Research assistant'}</h2>
        </div>
        <button
          aria-label={state.assistantOpen ? 'Collapse AI assistant' : 'Expand AI assistant'}
          aria-expanded={state.assistantOpen}
          onClick={() => dispatch({ type: 'assistant', open: !state.assistantOpen })}
        >
          {state.assistantOpen ? '−' : '＋'}
        </button>
      </div>
      {state.assistantOpen && (
        <>
          <div className="assistant-context">
            <span className="status-dot" />
            {zh ? '当前研究：' : 'Researching '}
            {state.activeTicker}
            <span>{zh ? '上下文已关联' : 'Context linked'}</span>
          </div>
          <div className="chat-messages" role="log" aria-live="polite">
            {!messages.length && (
              <div className="assistant-welcome">
                <span className="assistant-glyph">✦</span>
                <h3>
                  {zh ? '从事件开始，理解价格变化。' : 'Start with the event. Understand the move.'}
                </h3>
                <p>
                  {zh
                    ? '从新闻卡片点击“深度解读”，或结合当前图表区间提问。'
                    : 'Ask about this chart window, or choose Ask AI on a news story.'}
                </p>
                <button
                  className="suggestion"
                  onClick={() =>
                    onSend(
                      zh
                        ? '概括当前图表区间的重要事件和价格表现'
                        : 'Summarize key events and price action in the visible chart window',
                    )
                  }
                >
                  {zh ? '概括当前研究区间' : 'Summarize this research window'} ↗
                </button>
              </div>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={
                  'chat-message ' + m.role + ' ' + m.status + (m.story ? ' ask-request' : '')
                }
              >
                {m.event_id === undefined && (
                  <small className="legacy-conversation">{term('legacy', zh)}</small>
                )}
                {m.provenance === 'demo' && (
                  <span className="demo-answer">
                    {zh ? '演示回答 · 非模型推理' : 'DEMO RESPONSE · NOT MODEL OUTPUT'}
                  </span>
                )}
                {m.story ? (
                  <>
                    <span className="ask-label">
                      ✦ ASK AI · {zh ? '事件归因' : 'EVENT ATTRIBUTION'}
                    </span>
                    <p className="ask-title">{m.story.title}</p>
                    <small>
                      {[sourceLabel(m.story, zh), newsTime(m.story.published_at, zh)]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </>
                ) : m.card && m.event_id !== undefined ? (
                  <EventCard
                    card={m.card}
                    reaction={m.reaction}
                    signals={m.signals}
                    zh={zh}
                    onCopy={() => void copy(m.text)}
                    onRetry={() => onRetry?.(m.id)}
                  />
                ) : m.role === 'assistant' && m.status === 'ready' ? (
                  <Answer text={m.text} />
                ) : (
                  <p>{m.text}</p>
                )}
                {m.status === 'loading' && <span className="typing">•••</span>}
                {m.role === 'assistant' && m.status === 'error' && onRetry && (
                  <button type="button" className="retry" onClick={() => onRetry(m.id)}>
                    {zh ? '重试' : 'Retry'}
                  </button>
                )}
              </div>
            ))}
            {!busy && followUps(messages.at(-1), zh).length > 0 && (
              <div className="follow-ups" aria-label={zh ? '继续追问' : 'Follow-up questions'}>
                {followUps(messages.at(-1), zh).map((q) => (
                  <button key={q} type="button" className="follow-up" onClick={() => onSend(q)}>
                    {q}
                  </button>
                ))}
              </div>
            )}
            <div ref={bottom} />
          </div>
          <form
            className="chat-composer"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim() && !busy) {
                onSend(draft.trim());
                setDraft('');
              }
            }}
          >
            <label className="sr-only" htmlFor="research-question">
              {zh ? '研究问题' : 'Research question'}
            </label>
            <textarea
              id="research-question"
              rows={2}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={
                zh ? '询问 ' + state.activeTicker + '…' : 'Ask about ' + state.activeTicker + '…'
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (draft.trim() && !busy) {
                    onSend(draft.trim());
                    setDraft('');
                  }
                }
              }}
            />
            <div>
              <span>{zh ? '新闻与行情上下文自动附加' : 'News + price context attached'}</span>
              {busy && onStop ? (
                <button
                  type="button"
                  className="stop"
                  onClick={onStop}
                  aria-label="Stop generating"
                >
                  ■
                </button>
              ) : (
                <button type="submit" disabled={!draft.trim() || busy} aria-label="Send question">
                  ↑
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </section>
  );
}
