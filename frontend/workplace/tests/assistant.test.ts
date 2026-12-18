import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnalysisContext, buildHistory, cardSummary } from '../src/context.ts';
import { parseMarkdown } from '../src/markdown.ts';
import { httpAnalysis, isCard } from '../src/api.ts';
import { demoAnalysis } from '../src/demo.ts';
import type { ChatMessage, EventCard } from '../src/types.ts';

const card: EventCard = {
  synthesis: 'Headline is negative but the price rose on heavy volume.',
  event: 'EU named AWS a gatekeeper.',
  reaction: 'Up after the open.',
  consistency: { verdict: 'diverged', explanation: 'Negative label, rising price.' },
  confounders: [],
  strength: { level: 'diverged', reason: 'Competing explanations.' },
  watch: ['Compliance details'],
};
const msg = (id: string, role: 'user' | 'assistant', text: string, extra = {}): ChatMessage => ({
  id,
  role,
  text,
  status: 'ready',
  event_id: 'event',
  ticker: 'AAA',
  ...extra,
});

test('Markdown subset renders lists and bold as data, never HTML', () => {
  const blocks = parseMarkdown('Three causes:\n1. **Priced in**\n2. Other <b>news</b>\n\n- a\n- b');
  assert.deepEqual(
    blocks.map((b) => b.kind),
    ['p', 'ol', 'ul'],
  );
  const list = blocks[1] as { kind: 'ol'; items: { text: string; bold: boolean }[][] };
  assert.deepEqual(list.items[0], [{ text: 'Priced in', bold: true }]);
  assert.equal(list.items[1][0].text, 'Other <b>news</b>');
  assert.deepEqual(parseMarkdown('## Title')[0], {
    kind: 'p',
    parts: [{ text: 'Title', bold: true }],
  });
});

test('history keeps finished turns only, summarizes cards and stays within server bounds', () => {
  const thread = [
    msg('1', 'user', 'Explain the story'),
    msg('2', 'assistant', 'raw card text', { card }),
    msg('3', 'assistant', 'Failed', { status: 'error' }),
    msg('4', 'user', 'Why diverge?'),
    msg('5', 'assistant', 'Typing', { status: 'loading' }),
  ];
  const turns = buildHistory(thread, 'event', 'AAA');
  assert.deepEqual(
    turns.map((t) => t.role),
    ['user', 'assistant', 'user'],
  );
  assert.equal(turns[1].text, cardSummary(thread[1]));
  assert.match(turns[1].text, /Consistency: diverged/);
  assert.match(turns[1].text, /heavy volume/);
  const long = Array.from({ length: 12 }, (_, i) => msg(String(i), 'user', 'x'.repeat(1400)));
  const bounded = buildHistory(long, 'event', 'AAA');
  assert.ok(bounded.length <= 8);
  assert.ok(bounded.reduce((n, t) => n + t.text.length, 0) <= 6000);
});

test('context carries mode and history; without a story it defaults to chat mode', () => {
  const story = buildAnalysisContext('AMZN', 'Q', null, [], null, {}, null);
  assert.equal(story.mode, 'chat');
  assert.deepEqual(story.history, []);
  const chat = buildAnalysisContext('AMZN', 'Q', null, [], null, {}, null, 'chat', [
    { role: 'user', text: 'Earlier' },
  ]);
  assert.equal(chat.history.length, 0); // Legacy/unbound turns never reach the model.
});

test('only well-formed cards are drawn; otherwise the text answer is used', async (t) => {
  assert.ok(isCard(card));
  assert.ok(!isCard({ ...card, strength: { level: 'huge', reason: 'x' } }));
  assert.ok(!isCard(null));
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({ text: 'plain', card: { event: 1 }, reaction: null, promptVersion: 'v' }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
  );
  const context = buildAnalysisContext('AMZN', 'Q', null, [], null, {}, null);
  const result = await httpAnalysis.analyze(context, new AbortController().signal);
  assert.equal(result.card, undefined);
  assert.equal(result.text, 'plain');
});

test('demo event answers are labelled cards without invented reaction numbers', async () => {
  const context = {
    ...buildAnalysisContext('AMZN', '解读', null, [], null, {}, null, 'event'),
    news: {
      id: 'n',
      revision: 'r',
      title: 'Story',
      summary: '',
      llm_summary: null,
      published_at: 1,
      aligned_at: null,
    },
  };
  const result = await demoAnalysis.analyze(context, new AbortController().signal);
  assert.equal(result.provenance, 'demo');
  assert.ok(isCard(result.card));
  assert.equal(result.reaction?.r_5m, null);
  assert.match(result.card!.event, /示例/);
});

test('v3 cards preserve transmission and boundary in follow-up context while older cards remain usable', () => {
  const v3 = { ...card, mechanism: 'If confirmed, costs could rise.', caveat: 'Headline only.' };
  assert.ok(isCard(v3));
  assert.ok(isCard(card));
  assert.ok(!isCard({ ...v3, mechanism: 42 }));
  assert.ok(!isCard({ ...v3, caveat: null }));
  const summary = cardSummary(msg('v3', 'assistant', 'plain', { card: v3 }));
  assert.match(summary, /Possible transmission: If confirmed, costs could rise/);
  assert.match(summary, /Boundary: Headline only/);
});

test('long v3 cards retain direction, strength and boundary within a single bounded history turn', () => {
  const long = {
    ...card,
    strength: { level: 'weak' as const, reason: 'Limited evidence' },
    synthesis: 'S'.repeat(1200),
    event: 'E'.repeat(600),
    mechanism: 'M'.repeat(600),
    caveat: 'L'.repeat(600),
    consistency: { verdict: 'diverged' as const, explanation: 'X'.repeat(600) },
  };
  const turns = buildHistory([msg('long', 'assistant', 'plain', { card: long })], 'event', 'AAA');
  assert.ok(turns[0].text.length <= 1500);
  assert.match(turns[0].text, /Boundary: L/);
  assert.match(turns[0].text, /Consistency: diverged/);
  assert.match(turns[0].text, /Strength: weak/);
});
