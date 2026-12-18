import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateCandles,
  alignNewsToTradingCandle,
  groupImportantNews,
  mergeCandles,
} from '../src/alignment.ts';
import { seconds } from '../src/format.ts';
import type { CandleData, NewsItem, TradingSession } from '../src/types.ts';
const calendar: TradingSession[] = [
  { date: '2026-11-20', open: seconds('2026-11-20T14:30Z'), close: seconds('2026-11-20T21:00Z') },
  { date: '2026-11-23', open: seconds('2026-11-23T14:30Z'), close: seconds('2026-11-23T21:00Z') },
];
const bar = (at: string, session = '2026-11-23'): CandleData => ({
  time: seconds(at),
  endTime: seconds(at) + 300,
  session,
  open: 100,
  high: 103,
  low: 99,
  close: 102,
  volume: 20,
});
const bars = [
  bar('2026-11-20T20:55Z', '2026-11-20'),
  bar('2026-11-23T14:30Z'),
  bar('2026-11-23T14:35Z'),
];
const news = (at: string, extra: Partial<NewsItem> = {}): NewsItem => ({
  id: at,
  revision: '1',
  symbols: ['AMZN'],
  title: 'Report',
  summary: 'Summary',
  publisher: null,
  url: null,
  published_at: seconds(at),
  updated_at: seconds(at) + 90,
  status: 'done',
  polarity: 'positive',
  confidence: 0.99,
  importance_score: 80,
  llm_summary: 'LLM summary',
  ...extra,
});
test('pre-market, Friday after-hours and weekend news all snap forward to the actual Monday open', () => {
  for (const at of [
    '2026-11-20T22:00Z',
    '2026-11-21T19:20Z',
    '2026-11-22T12:00Z',
    '2026-11-23T13:00Z',
  ]) {
    const item = alignNewsToTradingCandle(news(at), bars, calendar);
    assert.equal(item.aligned_at, bars[1].time);
    assert.equal(item.alignment, 'next-session');
    assert.equal(item.published_at, seconds(at));
  }
});
test('open and close use half-open boundaries; an exact new candle belongs to the new candle', () => {
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-23T14:30Z'), bars, calendar).alignment,
    'same-candle',
  );
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-23T14:35Z'), bars, calendar).aligned_at,
    bars[2].time,
  );
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-20T21:00Z'), bars, calendar).aligned_at,
    bars[1].time,
  );
});
test('missing intraday minutes do not snap to a different candle or the next session', () => {
  const item = alignNewsToTradingCandle(news('2026-11-23T14:42Z'), bars, calendar);
  assert.equal(item.aligned_at, null);
  assert.equal(item.alignment, 'missing-minute');
});
test('future market opens without received bars remain pending; missing open is labeled as next available', () => {
  const pending = alignNewsToTradingCandle(news('2026-11-21T12:00Z'), bars.slice(0, 1), calendar);
  assert.equal(pending.aligned_at, null);
  assert.equal(pending.alignment, 'awaiting-candle');
  const missingOpen = alignNewsToTradingCandle(news('2026-11-21T12:00Z'), [bars[2]], calendar);
  assert.equal(missingOpen.aligned_at, bars[2].time);
  assert.equal(missingOpen.alignment, 'next-available-candle');
});
test('calendar-provided holidays, early closes and DST do not rely on a hardcoded UTC offset', () => {
  const sessions: TradingSession[] = [
    { date: '2026-10-30', open: seconds('2026-10-30T13:30Z'), close: seconds('2026-10-30T20:00Z') },
    { date: '2026-11-02', open: seconds('2026-11-02T14:30Z'), close: seconds('2026-11-02T21:00Z') },
    { date: '2026-11-25', open: seconds('2026-11-25T14:30Z'), close: seconds('2026-11-25T21:00Z') },
    { date: '2026-11-27', open: seconds('2026-11-27T14:30Z'), close: seconds('2026-11-27T18:00Z') },
    { date: '2026-11-30', open: seconds('2026-11-30T14:30Z'), close: seconds('2026-11-30T21:00Z') },
  ];
  const received = sessions.map((s) => bar(new Date(s.open * 1000).toISOString(), s.date));
  assert.equal(
    alignNewsToTradingCandle(news('2026-10-31T16:00Z'), received, sessions).aligned_at,
    seconds('2026-11-02T14:30Z'),
  );
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-26T16:00Z'), received, sessions).aligned_at,
    seconds('2026-11-27T14:30Z'),
  );
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-27T18:00Z'), received, sessions).aligned_at,
    seconds('2026-11-30T14:30Z'),
  );
});
test('missing calendar never guesses off-session mapping; invalid publication and no bars stay unmarked', () => {
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-21T16:00Z'), bars, []).alignment,
    'calendar-required',
  );
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-21T16:00Z', { published_at: null }), bars, calendar)
      .aligned_at,
    null,
  );
  assert.equal(alignNewsToTradingCandle(news('2026-11-21T16:00Z'), [], calendar).aligned_at, null);
  assert.equal(
    alignNewsToTradingCandle(news('2026-11-23T14:31Z'), bars, []).alignment,
    'same-candle',
  );
});
test('importance is inclusive at 75, independent from confidence, classification and stock scope', () => {
  const items = [
    news('2026-11-21T16:00Z', { importance_score: 75 }),
    news('2026-11-22T16:00Z', { importance_score: 90 }),
    news('2026-11-21T16:01Z', { importance_score: 74.99 }),
    news('2026-11-21T16:02Z', { importance_score: null, confidence: 1 }),
    news('2026-11-21T16:03Z', { status: 'pending' }),
    news('2026-11-21T16:04Z', { symbols: ['NVDA'] }),
    news('2026-11-21T16:05Z', { importance_score: NaN }),
    news('2026-11-21T16:06Z', { polarity: null }),
  ].map((n) => alignNewsToTradingCandle(n, bars, calendar));
  const groups = groupImportantNews(items, 'AMZN');
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].items[0].importance_score, 90);
  assert.deepEqual(groupImportantNews([], 'AMZN'), []);
});
test('Jev markers start at 71 while historical and unknown scores keep 75', () => {
  const items = [
    { importance_score: 70, importance_model: 'jev-1.14.0' },
    { importance_score: 71, importance_model: 'jev-1.14.0' },
    { importance_score: 74, importance_model: 'gemini-3.1-flash-lite' },
    { importance_score: 74 },
  ].map((fields) => alignNewsToTradingCandle(news('2026-11-21T16:00Z', fields), bars, calendar));
  const groups = groupImportantNews(items, 'AMZN');
  assert.deepEqual(
    groups.flatMap((g) => g.items.map((i) => i.importance_score)),
    [71],
  );
  assert.deepEqual(groupImportantNews(items, 'AMZN', 80), []);
});
test('same-minute correction replaces volume and OHLC without duplicate candles or crossing gaps', () => {
  const first = { ...bars[1], endTime: bars[1].time + 60 },
    second = { ...first, time: first.time + 60, endTime: first.time + 120 };
  const merged = mergeCandles(
    [first, second],
    [{ ...second, high: 108, close: 107, volume: 50 }],
    false,
    ['2026-11-23'],
  );
  const result = aggregateCandles(merged);
  assert.equal(result.length, 1);
  assert.equal(result[0].volume, 70);
  assert.equal(result[0].high, 108);
  assert.equal(
    aggregateCandles([first, { ...second, time: first.time + 180, endTime: first.time + 240 }])
      .length,
    2,
  );
  assert.deepEqual(mergeCandles(merged, [], true, []), []);
});

test('older stories do not jump to the first session in a bounded calendar', () => {
  const item = alignNewsToTradingCandle(news('2025-01-01T12:00Z'), bars, calendar);
  assert.equal(item.aligned_at, null);
  assert.equal(item.alignment, 'calendar-required');
});
