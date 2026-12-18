import test from 'node:test';
import assert from 'node:assert/strict';
import { workplaceReducer, initialState } from '../src/store.tsx';
import { buildAnalysisContext } from '../src/context.ts';
import { demoCalendar, demoCharts, demoNews, demoQuotes } from '../src/demo.ts';
import { alignNewsToTradingCandle } from '../src/alignment.ts';
import { loadChart, loadNews } from '../src/api.ts';
test('switching ticker resets chart hover, range and story selection but keeps per-stock chat histories', () => {
  const state = {
    ...initialState,
    selectedNewsId: 'old',
    hoveredNewsId: 'old',
    visibleWindow: { from: 1, to: 2 },
    chats: { AMZN: [{ id: 'm', role: 'user' as const, text: 'Hello', status: 'ready' as const }] },
  };
  const next = workplaceReducer(state, { type: 'ticker', ticker: 'NVDA' });
  assert.equal(next.activeTicker, 'NVDA');
  assert.equal(next.visibleWindow, null);
  assert.equal(next.selectedNewsId, null);
  assert.equal(next.hoveredNewsId, null);
  assert.equal(next.chats.AMZN.length, 1);
  const replied = workplaceReducer(next, {
    type: 'reply',
    ticker: 'AMZN',
    id: 'm',
    update: { text: 'Old ticker reply' },
  });
  assert.equal(replied.chats.NVDA, undefined);
  assert.equal(replied.chats.AMZN[0].text, 'Old ticker reply');
});
test('Ask AI context snapshots original publication, aligned candle, prior close and active window', () => {
  const n = alignNewsToTradingCandle(
    demoNews.find((n) => n.id === 'AMZN-2')!,
    demoCharts.AMZN,
    demoCalendar,
  );
  const quote = demoQuotes[0],
    window = { from: demoCalendar[1].open, to: demoCalendar[1].close };
  const context = buildAnalysisContext(
    'AMZN',
    'Analyze',
    n,
    demoCharts.AMZN,
    quote,
    { '2026-11-23': 200 },
    window,
  );
  assert.equal(context.news?.published_at, n.published_at);
  assert.equal(context.news?.aligned_at, demoCalendar[1].open);
  assert.equal(context.market.candle?.time, demoCalendar[1].open);
  assert.equal(context.ticker, 'AMZN');
  assert.equal(context.visibleWindow, window);
  assert.ok(context.market.changePercent !== null);
  assert.ok(context.asOf.endsWith('Z'));
});
test('chart questions include the entire last visible candle and omit later prices from the candle snapshot', () => {
  const [first, last] = demoCharts.AMZN;
  const window = { from: first.time, to: last.time };
  const context = buildAnalysisContext(
    'AMZN',
    'What changed?',
    null,
    demoCharts.AMZN,
    null,
    {},
    window,
  );
  assert.equal(context.news, null);
  assert.equal(context.market.candle, last);
  assert.deepEqual(context.visibleWindow, { from: first.time, to: last.endTime - 1 });
  assert.equal(window.to, last.time);
});
test('legacy close-only API never fabricates open/high/low/volume', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          rows: [['2026-11-23T14:30:00Z', 100, '2026-11-23']],
          version: 1,
          sessions: ['2026-11-23'],
          reset: true,
        }),
      ),
  );
  const result = await loadChart('AMZN', '1D', new AbortController().signal);
  assert.equal(result.span, '1D');
  assert.equal(result.candles[0].close, 100);
  assert.equal(result.candles[0].open, null);
  assert.equal(result.candles[0].volume, null);
});
test('news adapter preserves absent importance and LLM summary instead of substituting confidence', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              story: '1',
              symbols: ['AMZN'],
              title: 'Report',
              summary: 'Original',
              at: '2026-11-23T15:00Z',
              published_at: '2026-11-23T14:30Z',
              status: 'done',
              confidence: 0.99,
              polarity: 'positive',
            },
          ],
          cursor: 1,
          more: false,
        }),
      ),
  );
  const result = await loadNews(new AbortController().signal);
  assert.equal(result.items[0].importance_score, null);
  assert.equal(result.items[0].llm_summary, null);
  assert.equal(result.items[0].confidence, 0.99);
});
test('news deltas remove retracted stories and replace a changed revision', async (t) => {
  const previous = demoNews.slice(0, 2);
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        JSON.stringify({
          items: [
            { story: previous[0].id, symbols: [] },
            {
              story: previous[1].id,
              symbols: ['AMZN'],
              revision: 'new',
              title: 'Correction',
              summary: 'New',
              at: '2026-11-23T15:00Z',
              importance_score: 88,
              importance_model: 'jev-1.14.0',
              llm_summary: 'Actual model text',
              status: 'done',
            },
          ],
          cursor: 99,
          more: false,
        }),
      ),
  );
  const result = await loadNews(new AbortController().signal, previous, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].revision, 'new');
  assert.equal(result.items[0].importance_score, 88);
  assert.equal(result.items[0].importance_model, 'jev-1.14.0');
});

test('stock search encodes company queries and adding uses the existing protected PUT contract', async (t) => {
  const { searchStocks, addWatchlistStock } = await import('../src/api.ts');
  const requests: { url: string; init: RequestInit }[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init: RequestInit = {}) => {
      requests.push({ url: String(input), init });
      return new Response(
        JSON.stringify(
          String(input).includes('/assets/search')
            ? { items: [{ symbol: 'TSLA', name: 'Tesla', exchange: 'NASDAQ' }] }
            : { ok: true },
        ),
      );
    },
  );
  const controller = new AbortController();
  assert.equal((await searchStocks('Tesla & Co', controller.signal))[0].symbol, 'TSLA');
  await addWatchlistStock(' tsla ', controller.signal);
  assert.equal(new URL(requests[0].url, 'http://localhost').searchParams.get('q'), 'Tesla & Co');
  assert.equal(requests[1].url, '/api/watchlist/TSLA');
  assert.equal(requests[1].init.method, 'PUT');
  assert.equal((requests[1].init.headers as Record<string, string>)['X-Jev-Action'], 'watchlist');
});
test('invalid stock syntax is rejected locally and backend error codes remain available for feedback', async (t) => {
  const { addWatchlistStock, ApiError } = await import('../src/api.ts');
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response(JSON.stringify({ error: 'limit' }), { status: 400 });
  });
  await assert.rejects(
    addWatchlistStock('../AAPL', new AbortController().signal),
    (error) => error instanceof ApiError && error.code === 'invalid_symbol',
  );
  assert.equal(calls, 0);
  await assert.rejects(
    addWatchlistStock('TSLA', new AbortController().signal),
    (error) => error instanceof ApiError && error.code === 'limit',
  );
});
