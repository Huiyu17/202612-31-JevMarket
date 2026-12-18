import test from 'node:test';
import assert from 'node:assert/strict';
import { filterNews, sentimentDisplay, sourceUrl, isNewsUpdated } from '../src/news.ts';
import { newsTime } from '../src/format.ts';
import { demoNews, demoCalendar, demoCharts } from '../src/demo.ts';
import { alignNewsToTradingCandle } from '../src/alignment.ts';
const news = demoNews
  .filter((n) => n.symbols.includes('AMZN'))
  .map((n) => alignNewsToTradingCandle(n, demoCharts.AMZN, demoCalendar));
test('news list sorts original publication in both directions without mutating the feed', () => {
  const before = news.map((n) => n.id);
  const desc = filterNews(news, { order: 'desc', minimum: null, window: null });
  const asc = filterNews(news, { order: 'asc', minimum: null, window: null });
  assert.deepEqual(
    asc.map((n) => n.id),
    desc.map((n) => n.id).reverse(),
  );
  assert.deepEqual(
    news.map((n) => n.id),
    before,
  );
  for (const order of ['asc', 'desc'] as const) {
    const result = filterNews([...news, { ...news[0], id: 'unknown-time', published_at: null }], {
      order,
      minimum: null,
      window: null,
    });
    assert.equal(result.at(-1)?.id, 'unknown-time');
  }
});
test('importance threshold is inclusive, excludes unknown scores even at zero, and allows clearing the filter', () => {
  const result = filterNews(news, { order: 'desc', minimum: 85, window: null });
  assert.equal(result.length, 3);
  assert.ok(result.some((n) => n.importance_score === 85));
  assert.equal(filterNews(news, { order: 'desc', minimum: 0, window: null }).length, 6);
  assert.equal(filterNews(news, { order: 'desc', minimum: null, window: null }).length, 7);
  assert.deepEqual(filterNews(news, { order: 'desc', minimum: 100, window: null }), []);
});
test('window filter uses reflected candle time, includes opening boundary and excludes unaligned news', () => {
  const open = demoCalendar[1].open;
  const result = filterNews([...news, { ...news[0], id: 'unmapped', aligned_at: null }], {
    order: 'desc',
    minimum: 75,
    window: { from: open, to: open },
  });
  assert.equal(result.length, 3);
  assert.ok(result.some((n) => n.id === 'AMZN-2'));
  assert.deepEqual(filterNews([], { order: 'asc', minimum: null, window: null }), []);
});

test('weak confidence stays visually inconclusive without changing underlying polarity', () => {
  const item = {
    ...news[0],
    status: 'done' as const,
    polarity: 'positive' as const,
    confidence: 0.5,
  };
  assert.deepEqual(sentimentDisplay(item, true), { tone: 'neutral', text: '倾向不明显 (50.0%)' });
  assert.equal(item.polarity, 'positive');
  assert.equal(
    sentimentDisplay({ ...item, polarity: 'negative', confidence: 0.5499 }, false).tone,
    'neutral',
  );
  assert.equal(sentimentDisplay({ ...item, confidence: 0.55 }, false).tone, 'positive');
  assert.equal(
    sentimentDisplay({ ...item, polarity: 'negative', confidence: 0.873 }, true).text,
    '看空 / 利空 (87.3%)',
  );
  for (const status of ['pending', 'review'] as const) {
    const display = sentimentDisplay({ ...item, status, confidence: 1 }, true);
    assert.equal(display.tone, 'neutral');
    assert.ok(!display.text.includes('%'));
  }
  for (const confidence of [null, NaN, 0.1, 2])
    assert.equal(sentimentDisplay({ ...item, confidence }, false).tone, 'neutral');
});
test('article links accept only absolute http(s), rejecting script/data/relative and credential URLs', () => {
  assert.equal(sourceUrl(' https://example.com/news?id=1 '), 'https://example.com/news?id=1');
  for (const value of [
    null,
    '',
    'javascript:alert(1)',
    'data:text/html,test',
    '//example.com/a',
    '/news/1',
    'https://user:pass@example.com/',
    'https://example.com/\ntext',
  ])
    assert.equal(sourceUrl(value), null);
});
test('updated badge compares original times and precise news dates include seconds and EST/EDT', () => {
  assert.equal(isNewsUpdated({ ...news[0], updated_at: news[0].published_at! }), false);
  assert.equal(isNewsUpdated({ ...news[0], published_at: null }), false);
  assert.equal(isNewsUpdated({ ...news[0], updated_at: news[0].published_at! + 1 }), true);
  assert.match(newsTime(Date.parse('2026-11-23T13:10:07Z') / 1000, false, true), /08:10:07 EST/);
  assert.match(newsTime(Date.parse('2026-07-06T13:10:07Z') / 1000, false, true), /09:10:07 EDT/);
  assert.equal(newsTime(NaN), '—');
});

test('sentiment filter uses displayed uncertainty and composes with importance scores without changing raw news', () => {
  const weak = {
    ...news[0],
    id: 'weak',
    polarity: 'negative' as const,
    confidence: 0.53,
    status: 'done' as const,
    importance_score: 90,
  };
  const items = [...news, weak];
  const opts = { order: 'desc' as const, minimum: null, window: null };
  assert.ok(filterNews(items, { ...opts, sentiment: 'neutral' }).some((n) => n.id === 'weak'));
  assert.ok(!filterNews(items, { ...opts, sentiment: 'negative' }).some((n) => n.id === 'weak'));
  assert.ok(filterNews(items, { ...opts, sentiment: 'pending' }).every((n) => n.status !== 'done'));
  assert.equal(filterNews(items, { ...opts, sentiment: 'negative', minimum: 90 }).length, 0);
  assert.equal(weak.polarity, 'negative');
  assert.equal(sentimentDisplay({ ...weak, confidence: 0.873 }, false, false).text, 'Negative');
});
