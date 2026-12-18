import { test as base, expect, type Page } from '@playwright/test';
import { demoCalendar, demoCharts, demoNews, demoQuotes } from '../src/demo';
import type { AnalysisContext } from '../src/types';
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});
async function liveRoutes(page: Page) {
  await page.route('**/api/quotes', (route) =>
    route.fulfill({
      json: {
        quotes: demoQuotes.map((q) => ({
          symbol: q.symbol,
          price: q.price,
          change: q.changePercent,
          at: new Date(q.updatedAt! * 1000).toISOString(),
        })),
      },
    }),
  );
  await page.route('**/api/chart?**', (route) => {
    const query = new URL(route.request().url()).searchParams,
      symbol = query.get('symbol') || 'AMZN';
    const bars = demoCharts[symbol].filter(
      (b) => query.get('range') === '5D' || b.session === '2026-11-23',
    );
    return route.fulfill({
      json: {
        rows: bars.map((b) => [
          new Date(b.time * 1000).toISOString(),
          b.open,
          b.high,
          b.low,
          b.close,
          b.volume,
          b.session,
        ]),
        version: 1,
        reset: true,
        sessions: [...new Set(bars.map((b) => b.session))],
        prior_closes: {
          '2026-11-20': 200,
          '2026-11-23': demoQuotes.find((q) => q.symbol === symbol)?.previousClose,
        },
      },
    });
  });
  await page.route('**/api/calendar', (route) =>
    route.fulfill({ json: { sessions: demoCalendar } }),
  );
  await page.route('**/api/news*', (route) =>
    route.fulfill({
      json: {
        items: demoNews.map((n) => ({
          ...n,
          story: n.id,
          at: new Date(n.updated_at * 1000).toISOString(),
          published_at: new Date(n.published_at! * 1000).toISOString(),
        })),
        cursor: 1,
        more: false,
      },
    }),
  );
}
test('one ticker updates chart, related news, table, assistant and actual sparklines without News Alerts navigation', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await expect(page.locator('.watch-row')).toHaveCount(5);
  await expect(page.locator('.sparkline')).toHaveCount(5);
  await expect(page.getByRole('navigation').getByText('News Alerts')).toHaveCount(0);
  await expect(page.locator('.research-stage canvas').first()).toBeVisible();
  await page.getByRole('button', { name: 'Select NVDA', exact: true }).click();
  await expect(page.locator('.chart-top h1')).toContainText('NVDA');
  await expect(page.locator('.news-panel h2')).toContainText('NVDA');
  await expect(page.locator('.assistant-context')).toContainText('NVDA');
  await expect(page.locator('.market-sidebar caption')).toContainText('NVDA');
  for (const id of await page
    .locator('.news-card')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.newsId)))
    expect(id).toMatch(/^NVDA-/);
  expect(await page.locator('[aria-label="Falling price sparkline"]').count()).toBeGreaterThan(0);
});
test('hover is a transient tooltip; clicking a grouped marker opens persistent details with original publication', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await expect(page.getByTestId('news-marker')).toHaveCount(3);
  const grouped = page.getByTestId('news-marker').filter({ hasText: '3' });
  await grouped.hover();
  await expect(page.getByRole('tooltip', { name: 'News preview' })).toBeVisible();
  await expect(page.locator('.story-content')).toHaveCount(0);
  await expect(page.getByRole('tooltip').getByRole('button')).toHaveCount(0);
  await grouped.click();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  const detail = page.getByRole('region', { name: 'News details', exact: true });
  await expect(detail.getByRole('button', { name: /Ask AI/ })).toHaveClass('ask-primary');
  await detail.getByRole('button', { name: 'Next story', exact: true }).click();
  await expect(detail).toContainText('Sat, Nov 21');
  await expect(detail).toContainText('Mon, Nov 23');
  await expect(detail).toContainText('Open');
  await expect(detail).toContainText('EST');
  await expect(detail.locator('h3')).toContainText('Weekend briefing');
  await page.getByTestId('news-marker').last().hover();
  await expect(page.getByRole('tooltip')).toBeVisible();
  await expect(detail.locator('h3')).toContainText('Weekend briefing');
  await page.locator('.instrument-header').hover();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(detail.locator('h3')).toContainText('Weekend briefing');
  await expect(page.locator('[data-news-id="AMZN-5"]')).toContainText('42');
  await expect(page.locator('[data-news-id="AMZN-6"]')).toContainText('Unscored');
});
test('chart marker hover locates news and hovering even an unmarked story moves the price crosshair', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await page.getByTestId('news-marker').first().hover();
  await expect(page.locator('.news-card.highlighted')).toHaveCount(1);
  await expect
    .poll(() =>
      page.locator('.news-card.highlighted').evaluate((el) => {
        const title = el.querySelector('.news-title')!.getBoundingClientRect(),
          list = el.closest('.news-list')!.getBoundingClientRect();
        // A complete source title/card can exceed a short list; locate its first line.
        return title.top >= list.top - 1 && title.top < list.bottom;
      }),
    )
    .toBe(true);
  const low = page.locator('[data-news-id="AMZN-5"]');
  await low.hover();
  await expect(page.locator('.chart-canvas-wrap')).toHaveAttribute(
    'data-hover-at',
    String(Date.parse('2026-11-23T17:20:00Z') / 1000),
  );
  await expect(page.locator('.ohlc')).toContainText('12:20');
});
test('market data opens beside the chart, follows zoom/pan, and collapsing it gives width back to the chart', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  const canvas = page.getByTestId('chart-canvas');
  const initialWidth = (await canvas.boundingBox())!.width;
  await page.getByRole('button', { name: 'Expand market data', exact: true }).click();
  await expect(page.locator('.market-body')).toBeVisible();
  const rows = page.locator('.market-sidebar tbody tr');
  await expect
    .poll(async () => (await canvas.boundingBox())!.width)
    .toBeLessThan(initialWidth - 150);
  // Check after the sidebar has taken space, when the chart has actually resized.
  await expect(rows).toHaveCount(156);
  // Read both edges in the same frame while the sidebar is expanding.
  const gap = await page.evaluate(() => {
    const chart = document.querySelector('.chart-panel')!.getBoundingClientRect();
    const sidebar = document.querySelector('.market-sidebar')!.getBoundingClientRect();
    return sidebar.left - chart.right;
  });
  expect(gap).toBeGreaterThanOrEqual(0);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => rows.count()).toBeLessThan(156);
  const beforePan = await rows.last().innerText();
  await page.getByRole('button', { name: 'Pan earlier', exact: true }).click();
  await expect.poll(() => rows.last().innerText()).not.toBe(beforePan);
  await page.getByRole('button', { name: 'Collapse market data', exact: true }).click();
  await expect(page.locator('.market-body')).toBeHidden();
  await expect
    .poll(async () => (await canvas.boundingBox())!.width)
    .toBeGreaterThan(initialWidth - 5);
});
test('news remains below the chart and supports collapse plus keyboard and pointer resizing', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  const chart = (await page.locator('.chart-workspace').boundingBox())!;
  const feed = (await page.locator('.news-panel').boundingBox())!;
  expect(feed.y).toBeGreaterThanOrEqual(chart.y + chart.height);
  const height = (await page.getByTestId('chart-canvas').boundingBox())!.height;
  await page.getByRole('button', { name: 'Collapse news list', exact: true }).click();
  await expect(page.locator('.news-feed-body')).toBeHidden();
  await expect
    .poll(async () => (await page.getByTestId('chart-canvas').boundingBox())!.height)
    .toBeGreaterThan(height + 100);
  await page.getByRole('button', { name: 'Expand news list', exact: true }).click();
  const separator = page.getByRole('separator', { name: 'Resize news list' });
  await separator.focus();
  await separator.press('ArrowUp');
  await expect(separator).toHaveAttribute('aria-valuenow', '260');
  await separator.hover();
  const handle = (await separator.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 4);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y - 56);
  await page.mouse.up();
  await expect(separator).toHaveAttribute('aria-valuenow', '320');
});
test('news time order and importance threshold filter strictly without changing markers or the opened detail', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  const cards = page.locator('.news-card');
  await expect(cards).toHaveCount(7);
  await expect(cards.first()).toHaveAttribute('data-news-id', 'AMZN-6');
  await page.getByRole('combobox', { name: 'Time order', exact: true }).selectOption('asc');
  await expect(cards.first()).toHaveAttribute('data-news-id', 'AMZN-3');
  await page.getByRole('combobox', { name: 'Time order', exact: true }).selectOption('desc');
  await page.getByRole('spinbutton', { name: 'Minimum importance score' }).fill('85');
  await expect(cards).toHaveCount(3);
  await page.locator('[data-news-id="AMZN-2"] .news-title').click();
  await expect(page.locator('.story-content h3')).toContainText('Weekend briefing');
  await page.getByRole('spinbutton', { name: 'Minimum importance score' }).fill('95');
  await expect(cards).toHaveCount(0);
  await expect(page.locator('.news-list')).toContainText('No related news');
  await expect(page.getByTestId('news-marker')).toHaveCount(3);
  await expect(page.locator('.story-content h3')).toContainText('Weekend briefing');
  await page.getByRole('spinbutton', { name: 'Minimum importance score' }).fill('');
  await expect(cards).toHaveCount(7);
});
test('details Ask AI sends the selected grouped story, closes cleanly, and resets on ticker switch', async ({
  page,
}) => {
  await liveRoutes(page);
  let payload: AnalysisContext | null = null;
  await page.route('**/api/assistant/analyze', async (route) => {
    expect(route.request().headers()['x-jev-action']).toBe('analyze');
    payload = route.request().postDataJSON();
    await route.fulfill({ json: { text: 'DETAIL ANALYSIS' } });
  });
  await page.goto('/');
  await page.getByTestId('news-marker').filter({ hasText: '3' }).press('Enter');
  const detail = page.getByRole('region', { name: 'News details', exact: true });
  await detail.getByRole('button', { name: 'Next story', exact: true }).click();
  await detail.getByRole('button', { name: /Ask AI/ }).click();
  await expect(page.locator('.chat-message.assistant')).toContainText('DETAIL ANALYSIS');
  expect(payload!.news!.id).toBe('AMZN-2');
  await detail.getByRole('button', { name: 'Close news details' }).click();
  await expect(page.locator('.story-content')).toHaveCount(0);
  await page.getByTestId('news-marker').first().click();
  await page.getByRole('button', { name: 'Select NVDA', exact: true }).click();
  await expect(page.locator('.story-content')).toHaveCount(0);
  await expect(page.locator('.story-placeholder')).toBeVisible();
});
test('Ask AI submits a real context request automatically with original and reflected times', async ({
  page,
}) => {
  await liveRoutes(page);
  let payload: AnalysisContext | null = null;
  await page.route('**/api/assistant/analyze', async (route) => {
    payload = route.request().postDataJSON() as AnalysisContext;
    await route.fulfill({ json: { text: 'SERVER ANALYSIS FOR AMZN' } });
  });
  await page.goto('/');
  await page
    .locator('[data-news-id="AMZN-2"]')
    .getByRole('button', { name: /Ask AI/ })
    .click();
  await expect(page.locator('.chat-message.assistant')).toContainText('SERVER ANALYSIS FOR AMZN');
  expect(payload!.ticker).toBe('AMZN');
  expect(payload!.news!.published_at).toBe(Date.parse('2026-11-21T19:20:00Z') / 1000);
  expect(payload!.news!.aligned_at).toBe(demoCalendar[1].open);
  expect(payload!.market.candle!.time).toBe(demoCalendar[1].open);
  expect(payload!.market.previousSessionClose).not.toBeNull();
  expect(payload!.visibleWindow).not.toBeNull();
});
test('Ask AI draws the event card from server numbers, then follow-ups carry history in chat mode', async ({
  page,
}) => {
  await liveRoutes(page);
  const payloads: AnalysisContext[] = [];
  await page.route('**/api/assistant/analyze', async (route) => {
    const body = route.request().postDataJSON() as AnalysisContext;
    payloads.push(body);
    if (body.mode === 'event')
      return route.fulfill({
        json: {
          text: 'card text',
          promptVersion: 'copilot-v2.0',
          card: {
            synthesis: 'Negative headline, but price and volume rose: weak link.',
            event: 'EU named the cloud unit a gatekeeper.',
            reaction: 'Rose after the open.',
            consistency: { verdict: 'diverged', explanation: 'Negative label but rising price.' },
            confounders: ['Another story'],
            strength: { level: 'diverged', reason: 'Competing explanations.' },
            watch: ['Compliance details'],
          },
          signals: {
            publisher: 'fiscal.ai',
            published_at: '2026-11-23T11:31:00Z',
            url: 'https://example.com/story',
            polarity: 'negative',
            confidence: 0.87,
            importance: 85,
          },
          reaction: {
            timing: 'next_session',
            baseline: 100,
            session: '2026-11-23',
            r_5m: 1.2,
            r_30m: null,
            r_session: null,
            session_complete: false,
            range_30m_pct: null,
            vol_ratio_30m: null,
          },
        },
      });
    await route.fulfill({ json: { text: 'Three causes:\n1. **Priced in**\n2. Other news' } });
  });
  await page.goto('/');
  await page
    .locator('[data-news-id="AMZN-2"]')
    .getByRole('button', { name: /Ask AI/ })
    .click();
  const card = page.locator('.event-card');
  await expect(card).toContainText('Divergent');
  await expect(card.locator('.synthesis')).toContainText('weak link');
  const strip = card.locator('.event-tags');
  await expect(strip).toContainText('Negative 87.0%');
  await expect(strip).toContainText('Importance 85/100');
  await expect(strip.getByRole('link', { name: 'Source ↗' })).toHaveAttribute(
    'href',
    'https://example.com/story',
  );
  await expect(card.locator('.reaction-tile').first()).toContainText('+1.20%');
  for (const index of [1, 2, 3]) {
    await expect(card.locator('.reaction-tile').nth(index)).toContainText('—');
  }
  await expect(card).toContainText('Another story');
  await expect(page.locator('.ask-request')).toContainText('ASK AI');
  expect(payloads[0].mode).toBe('event');
  expect(payloads[0].history).toEqual([]);
  await page.getByRole('button', { name: 'Why did price and sentiment diverge?' }).click();
  await expect(page.locator('.chat-message.assistant strong')).toHaveText('Priced in');
  expect(payloads[1].mode).toBe('chat');
  expect(payloads[1].history.map((t) => t.role)).toEqual(['user', 'assistant']);
  expect(payloads[1].history[1].text).toContain('Consistency: diverged');
  await expect(page.locator('.follow-ups')).toHaveCount(0);
});
test('A then B follow-ups retain only the bound event history even when article selection changes', async ({
  page,
}) => {
  await liveRoutes(page);
  const payloads: AnalysisContext[] = [];
  await page.route('**/api/assistant/analyze', async (route) => {
    const body = route.request().postDataJSON() as AnalysisContext;
    payloads.push(body);
    await route.fulfill({
      json: { text: 'Answer for ' + body.event_id, cited_fields: ['news.title'] },
    });
  });
  await page.goto('/');
  for (const eventId of ['AMZN-2', 'AMZN-1']) {
    await page
      .locator('[data-news-id="' + eventId + '"]')
      .getByRole('button', { name: /Ask AI/ })
      .click();
    await expect(page.locator('.chat-message.assistant').last()).toContainText(
      'Answer for ' + eventId,
    );
    await page
      .getByRole('textbox', { name: 'Research question', exact: true })
      .fill('How does this affect valuation?');
    await page.getByRole('button', { name: 'Send question', exact: true }).click();
    await expect.poll(() => payloads.length).toBe(eventId === 'AMZN-2' ? 2 : 4);
    await expect(page.locator('.chat-message.assistant').last()).toContainText(
      'Answer for ' + eventId,
    );
    const followup = payloads.at(-1)!;
    expect(followup.event_id).toBe(eventId);
    expect(followup.history.length).toBeGreaterThan(0);
    expect(
      followup.history.every((turn) => turn.event_id === eventId && turn.ticker === 'AMZN'),
    ).toBe(true);
  }
  await page.locator('[data-news-id="AMZN-2"]').locator('.news-title').click();
  await page
    .getByRole('textbox', { name: 'Research question', exact: true })
    .fill('Continue this AI event');
  await page.getByRole('button', { name: 'Send question', exact: true }).click();
  await expect.poll(() => payloads.length).toBe(5);
  expect(payloads[4].event_id).toBe('AMZN-1');
  expect(payloads[4].history.some((turn) => turn.text.includes('Answer for AMZN-2'))).toBe(false);
});
test('a late story answer stays with AMZN while NVDA gets its own chart answer', async ({
  page,
}) => {
  await liveRoutes(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: AnalysisContext[] = [];
  await page.route('**/api/assistant/analyze', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['x-jev-action']).toBe('analyze');
    const context: AnalysisContext = request.postDataJSON();
    requests.push(context);
    if (context.ticker === 'AMZN') await gate;
    await route.fulfill({ json: { text: context.ticker + ' answer' } });
  });
  await page.goto('/');
  await page.locator('[data-news-id="AMZN-2"] .ask-link').click();
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0].news).toMatchObject({ id: 'AMZN-2', revision: 'demo-v1' });
  await page.getByRole('button', { name: 'Select NVDA', exact: true }).click();
  await expect(page.getByText('Views synchronized', { exact: true })).toBeVisible();
  await expect(page.locator('.chat-message')).toHaveCount(0);
  await page.getByRole('button', { name: /Summarize this research window/ }).click();
  const answer = page.locator('.chat-message.assistant');
  await expect(answer).toHaveText('NVDA answer');
  expect(requests[1]).toMatchObject({ ticker: 'NVDA', news: null });
  expect(requests[1].visibleWindow?.from).toBe(demoCalendar[0].open);
  const late = page.waitForResponse('**/api/assistant/analyze', { timeout: 3000 });
  release();
  await late;
  await expect(answer).toHaveText('NVDA answer');
  await page.getByRole('button', { name: 'Select AMZN', exact: true }).click();
  await expect(answer).toHaveText('AMZN answer');
  expect(requests).toHaveLength(2);
});
test('news cursor updates the open story and clears AI details after a correction', async ({
  page,
}) => {
  await liveRoutes(page);
  const story = demoNews.find((n) => n.id === 'AMZN-2')!;
  await page.route('**/api/news*', (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('after'));
    return route.fulfill({
      json: {
        items: [
          {
            ...story,
            story: story.id,
            at: new Date(story.updated_at * 1000).toISOString(),
            published_at: new Date(story.published_at! * 1000).toISOString(),
            revision: after < 2 ? 'first' : 'correction',
            importance_score: after === 1 ? 86 : after >= 3 ? 71 : null,
            importance_model:
              after === 1 ? 'gemini-3.1-flash-lite' : after >= 3 ? 'jev-1.14.0' : null,
            llm_summary: after === 1 ? 'Model assessment' : null,
          },
        ],
        more: false,
        cursor: after + 1,
      },
    });
  });
  await page.goto('/');
  await page.locator('.news-title').click();
  const detail = page.getByTestId('news-details-content');
  await expect(detail.locator('.importance-value')).toHaveText('Unscored');
  await expect(page.getByTestId('news-marker')).toHaveCount(0);
  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refresh();
  await expect(detail.locator('.importance-value')).toHaveText('86/100');
  await expect(detail).toContainText('Gemini · Importance score');
  await expect(detail.getByRole('heading', { name: 'AI summary' })).toBeVisible();
  await expect(detail).toContainText('Model assessment');
  await expect(detail).toContainText(story.summary);
  await expect(page.getByTestId('news-marker')).toHaveCount(1);
  await refresh();
  await expect(detail.locator('.importance-value')).toHaveText('Unscored');
  await expect(detail).not.toContainText('Model assessment');
  await expect(page.getByTestId('news-marker')).toHaveCount(0);
  await refresh();
  await expect(detail.locator('.importance-value')).toHaveText('71/100');
  await expect(detail).toContainText('Jev · Importance score');
  await expect(detail).toContainText(story.summary);
  await expect(detail.getByRole('heading', { name: 'AI summary' })).toHaveCount(0);
  await expect(page.getByTestId('news-marker')).toHaveCount(1);
});
test('light glass is default, dark mode persists, Chinese and assistant folding work', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Collapse AI assistant', exact: true }).click();
  await expect(page.locator('.chat-composer')).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand AI assistant', exact: true }).click();
  await expect(page.locator('.chat-composer')).toBeVisible();
  await page.getByRole('button', { name: 'Switch language', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(page.locator('.news-panel h2')).toContainText('新闻列表');
});
test('mobile layout remains within the viewport and unavailable AI is explicit rather than fabricated', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await liveRoutes(page);
  await page.route('**/api/assistant/analyze', (route) =>
    route.fulfill({ status: 503, json: { error: 'not_configured' } }),
  );
  await page.goto('/');
  await page
    .locator('[data-news-id="AMZN-2"]')
    .getByRole('button', { name: /Ask AI/ })
    .click();
  await expect(page.locator('.chat-message.error')).toContainText('not connected');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('switching from demo to an unavailable live source never retains demo prices as live data', async ({
  page,
}) => {
  await page.route('**/api/**', (route) =>
    route.fulfill({ status: 503, json: { error: 'offline' } }),
  );
  await page.goto('/?demo=1');
  await expect(page.locator('.instrument-price strong')).not.toHaveText('—');
  await page.getByRole('button', { name: 'Use live data', exact: true }).click();
  await expect(page.locator('.data-notice[role="alert"]')).toBeVisible();
  await expect(page.locator('.instrument-price strong')).toHaveText('—');
  await expect(page.locator('.watch-row')).toHaveCount(0);
  await expect(page.locator('.mode-badge')).toContainText('LIVE API');
});

test('short desktop viewports keep news below and market data collapsed to protect chart width', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?demo=1');
  await expect(page.getByRole('button', { name: 'Expand market data', exact: true })).toBeVisible();
  expect((await page.getByTestId('chart-canvas').boundingBox())!.height).toBeGreaterThan(170);
});

test('search by company adds a demo stock with keyboard control, synchronizes views and persists without duplicates', async ({
  page,
}) => {
  const writes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT') writes.push(request.url());
  });
  await page.goto('/?demo=1');
  const search = page.getByRole('searchbox', { name: 'Search stocks', exact: true });
  await search.fill('tesla');
  const result = page
    .getByRole('region', { name: 'Stock search results' })
    .getByRole('button', { name: 'Add TSLA', exact: true });
  await expect(result).toContainText('Tesla');
  await search.press('ArrowDown');
  await expect(result).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.watch-row')).toHaveCount(6);
  await expect(page.locator('.chart-top h1')).toContainText('TSLA');
  await expect(page.locator('.assistant-context')).toContainText('TSLA');
  await expect(page.locator('.news-panel h2')).toContainText('TSLA');
  await expect(page.locator('.watch-notice')).toContainText('Added TSLA');
  await expect(search).toHaveValue('');
  await search.fill('tsla');
  await expect(page.locator('.stock-result')).toContainText('Added');
  await page
    .getByRole('region', { name: 'Stock search results' })
    .getByRole('button', { name: 'Select TSLA', exact: true })
    .click();
  await expect(page.locator('.watch-row')).toHaveCount(6);
  await page.reload();
  await expect(page.locator('.watch-row')).toHaveCount(6);
  expect(writes).toEqual([]);
});

test('live stock addition validates through PUT, reloads membership and news, then shows pending market data honestly', async ({
  page,
}) => {
  await liveRoutes(page);
  let added = false;
  const writes: { url: string; header: string | undefined }[] = [],
    newsRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/news') newsRequests.push(request.url());
  });
  await page.route('**/api/assets/search?**', (route) =>
    route.fulfill({
      json: { items: [{ symbol: 'TSLA', name: 'Tesla, Inc.', exchange: 'NASDAQ' }] },
    }),
  );
  await page.route('**/api/watchlist/TSLA', async (route) => {
    writes.push({ url: route.request().url(), header: route.request().headers()['x-jev-action'] });
    added = true;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/quotes', (route) =>
    route.fulfill({
      json: {
        quotes: [
          ...demoQuotes.map((q) => ({
            symbol: q.symbol,
            price: q.price,
            change: q.changePercent,
            at: new Date(q.updatedAt! * 1000).toISOString(),
            state: 'ready',
          })),
          ...(added
            ? [{ symbol: 'TSLA', price: null, change: null, at: null, state: 'loading' }]
            : []),
        ],
      },
    }),
  );
  await page.route('**/api/chart?**', (route) =>
    new URL(route.request().url()).searchParams.get('symbol') === 'TSLA'
      ? route.fulfill({
          json: { rows: [], version: null, sessions: [], reset: true, prior_closes: {} },
        })
      : route.fallback(),
  );
  await page.goto('/');
  await page.getByRole('searchbox', { name: 'Search stocks' }).fill('tesla');
  await page
    .getByRole('region', { name: 'Stock search results' })
    .getByRole('button', { name: 'Add TSLA', exact: true })
    .click();
  await expect(page.locator('.watch-row')).toHaveCount(6);
  await expect(page.locator('.chart-top h1')).toContainText('TSLA');
  await expect(page.locator('.instrument-price strong')).toHaveText('—');
  await expect(page.locator('.ohlc')).toContainText('Loading market data');
  await expect(page.locator('.watch-symbol').filter({ hasText: 'TSLA' })).toContainText(
    'Tesla, Inc.',
  );
  expect(writes).toHaveLength(1);
  expect(writes[0].header).toBe('watchlist');
  await expect.poll(() => newsRequests.length).toBeGreaterThan(1);
  expect(new URL(newsRequests.at(-1)!).searchParams.has('after')).toBe(false);
});

for (const [code, status, message] of [
  ['invalid_symbol', 400, 'valid active US stock ticker'],
  ['limit', 400, 'watchlist limit'],
  ['validation_unavailable', 503, 'temporarily unavailable'],
] as const) {
  test(
    'live addition reports ' + code + ' without adding or switching to an invalid row',
    async ({ page }) => {
      await liveRoutes(page);
      await page.route('**/api/assets/search?**', (route) =>
        route.fulfill({ json: { items: [{ symbol: 'TSLA', name: 'Tesla', exchange: 'NASDAQ' }] } }),
      );
      await page.route('**/api/watchlist/TSLA', (route) =>
        route.fulfill({ status, json: { error: code } }),
      );
      await page.goto('/');
      await page.getByRole('searchbox', { name: 'Search stocks' }).fill('tsla');
      await page
        .getByRole('region', { name: 'Stock search results' })
        .getByRole('button', { name: 'Add TSLA', exact: true })
        .click();
      await expect(page.locator('.watch-notice[role="alert"]')).toContainText(message);
      await expect(page.locator('.chart-top h1')).toContainText('AMZN');
      await page.getByRole('searchbox', { name: 'Search stocks' }).fill('');
      await expect(page.locator('.watch-row')).toHaveCount(5);
    },
  );
}

test('a late search reply cannot replace the results of a newer company query', async ({
  page,
}) => {
  await liveRoutes(page);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/assets/search?**', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q === 'apple') {
      await gate;
      try {
        await route.fulfill({
          json: { items: [{ symbol: 'AAPL', name: 'Apple', exchange: 'NASDAQ' }] },
        });
      } catch {
        /* aborted older search */
      }
    } else
      await route.fulfill({
        json: { items: [{ symbol: 'TSLA', name: 'Tesla', exchange: 'NASDAQ' }] },
      });
  });
  await page.goto('/');
  const search = page.getByRole('searchbox', { name: 'Search stocks' });
  const first = page.waitForRequest(
    (r) =>
      r.url().includes('/api/assets/search?') && new URL(r.url()).searchParams.get('q') === 'apple',
  );
  await search.fill('apple');
  await first;
  await search.fill('tesla');
  await expect(page.locator('.stock-result')).toContainText('TSLA');
  release();
  await expect(page.locator('.stock-result')).toHaveCount(1);
  await expect(page.locator('.stock-result')).not.toContainText('AAPL');
});

test('narrow screens can expand market data without horizontal page overflow and retain news filters', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?demo=1');
  await page.getByRole('button', { name: 'Expand market data', exact: true }).click();
  await expect(page.locator('.market-body')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await page.getByTestId('chart-canvas').boundingBox())!.width).toBeGreaterThan(100);
  await page.getByRole('button', { name: 'Collapse market data', exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Minimum importance score' }).fill('85');
  await expect(page.locator('.news-card')).toHaveCount(3);
});

test('right details preserve the full source summary and reset scroll when browsing grouped stories', async ({
  page,
}) => {
  await liveRoutes(page);
  const full = 'SOURCE BEGIN\n' + 'A complete source paragraph. '.repeat(180) + '\nSOURCE END';
  await page.route('**/api/news*', (route) =>
    route.fulfill({
      json: {
        items: demoNews.map((n) => ({
          ...n,
          story: n.id,
          summary: full,
          at: new Date(n.updated_at * 1000).toISOString(),
          published_at: new Date(n.published_at! * 1000).toISOString(),
        })),
        cursor: 1,
        more: false,
      },
    }),
  );
  await page.goto('/');
  await page.getByTestId('news-marker').filter({ hasText: '3' }).click();
  const content = page.getByTestId('news-details-content');
  await expect(content).toContainText('SOURCE BEGIN');
  await expect(content).toContainText('SOURCE END');
  await content.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page
    .getByRole('region', { name: 'News details', exact: true })
    .getByRole('button', { name: 'Next story', exact: true })
    .click();
  await expect.poll(() => content.evaluate((el) => el.scrollTop)).toBe(0);
});

test('news cards show source, original time, revision badge and symbols; details link safely to the publisher and preserve empty summaries', async ({
  page,
}) => {
  await liveRoutes(page);
  const headline = 'Complete source headline ' + 'with all the supplied words '.repeat(10);
  await page.route('**/api/news*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            story: 'source-story',
            revision: 'r1',
            symbols: ['AMZN', 'AAPL'],
            title: headline,
            summary: '',
            publisher: 'Example Wire',
            original_publisher: 'Example Wire',
            source_verified: true,
            url: 'https://example.com/article/123',
            published_at: '2026-11-23T13:10:07Z',
            at: '2026-11-23T13:15:09Z',
            status: 'done',
            polarity: 'positive',
            confidence: 0.873,
          },
        ],
        cursor: 1,
        more: false,
      },
    }),
  );
  await page.goto('/');
  const card = page.locator('.news-card');
  await expect(card.locator('.news-publisher')).toHaveText('Original source: Example Wire');
  await expect(card.locator('.news-title')).toHaveText(headline);
  await expect(card.locator('.news-symbols > span')).toHaveText(['AMZN', 'AAPL']);
  await expect(card.locator('.updated-badge')).toHaveText('Updated');
  await expect(card.locator('.news-source-meta time')).toContainText('08:10');
  await expect(card.getByTestId('news-sentiment')).toHaveText('Positive (87.3%)');
  await card.locator('.news-title').click();
  const detail = page.getByRole('region', { name: 'News details', exact: true });
  await expect(detail.locator('h3')).toHaveText(headline);
  await expect(detail).toContainText('08:10:07 EST');
  await expect(detail).toContainText('08:15:09 EST');
  await expect(detail.locator('.story-text p')).toHaveText(
    'This source did not provide a summary.',
  );
  const link = detail.getByRole('link', { name: 'Read full article at Example Wire ↗' });
  await expect(link).toHaveAttribute('href', 'https://example.com/article/123');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await page.getByRole('button', { name: 'Switch language' }).click();
  await expect(page.locator('.news-card').getByTestId('news-sentiment')).toHaveText(
    '看多 / 利好 (87.3%)',
  );
  await expect(page.locator('.story-text p')).toHaveText('该来源未提供摘要');
  await expect(page.locator('.source-link')).toContainText('前往 Example Wire 阅读全文');
});

test('weak and unfinished analysis is muted, no stale confidence leaks, and unsafe or absent article URLs stay unclickable', async ({
  page,
}) => {
  await liveRoutes(page);
  await page.route('**/api/news*', (route) =>
    route.fulfill({
      json: {
        items: [
          ...(['done', 'pending', 'review'] as const).map((status, index) => ({
            story: 'state-' + index,
            symbols: ['AMZN'],
            title: 'State ' + status,
            summary: '   ',
            publisher: null,
            url: index === 0 ? 'javascript:alert(1)' : null,
            published_at: '2026-11-23T16:40:00Z',
            at: '2026-11-23T16:40:00Z',
            status,
            polarity: 'negative',
            confidence: status === 'done' ? 0.53 : 0.99,
          })),
        ],
        cursor: 1,
        more: false,
      },
    }),
  );
  await page.goto('/');
  const cards = page.locator('.news-card');
  await expect(cards).toHaveCount(3);
  await expect(page.locator('.updated-badge')).toHaveCount(0);
  await expect(cards.first().getByTestId('news-sentiment')).toHaveText('No clear tendency (53.0%)');
  await expect(cards.nth(1).getByTestId('news-sentiment')).toHaveText('Analyzing');
  await expect(cards.nth(2).getByTestId('news-sentiment')).toHaveText('Awaiting review');
  for (const card of await cards.all()) {
    await card.locator('.news-title').click();
    await expect(page.locator('.source-link')).toHaveCount(0);
    await expect(page.locator('.source-unavailable')).toBeVisible();
    await expect(page.locator('.story-tags .news-sentiment')).toHaveClass(/neutral/);
  }
  await expect(page.locator('.story-facts')).not.toContainText('99.0%');
});

test('reference headline cards use sentiment tint, one Reading state and importance scores; details put the full summary before distinct metrics', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  const positive = page.locator('[data-news-id="AMZN-0"]');
  const negative = page.locator('[data-news-id="AMZN-1"]');
  await expect(positive).toHaveClass(/tone-positive/);
  await expect(negative).toHaveClass(/tone-negative/);
  await expect(page.locator('.news-summary')).toHaveCount(0);
  await positive.locator('.news-title').click();
  await expect(positive.locator('.reading-indicator')).toHaveText('Reading');
  await expect(positive.getByLabel('Importance score', { exact: true })).toHaveText(
    'Importance 88/100',
  );
  await negative.locator('.news-title').click();
  await expect(page.locator('.reading-indicator')).toHaveCount(1);
  await expect(negative.locator('.reading-indicator')).toHaveText('Reading');
  await expect(negative).toHaveClass(/opened/);
  const detail = page.getByRole('region', { name: 'News details', exact: true });
  await expect(detail.locator('h2')).toHaveText('Article details');
  await expect(detail.locator('.story-metrics .news-sentiment')).toHaveText('Negative');
  await expect(detail.locator('.story-metrics')).toContainText('Jev · Confidence');
  await expect(detail.locator('.story-metrics')).toContainText('87.3%');
  await expect(detail.locator('.importance-value')).toHaveText('81/100');
  expect(
    await detail
      .locator('.story-text')
      .evaluate(
        (el) =>
          !!(
            el.compareDocumentPosition(el.parentElement!.querySelector('.story-metrics')!) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
  ).toBe(true);
  await expect(detail.locator('.story-text')).not.toContainText('AI summary');
  await expect(detail.getByRole('button', { name: /Ask AI/ })).toBeVisible();
});

test('sentiment dropdown filters the feed while chart markers and a selected article remain stable', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await page.locator('[data-news-id="AMZN-0"] .news-title').click();
  await page.getByRole('combobox', { name: 'Sentiment filter' }).selectOption('negative');
  await expect(page.locator('.news-card')).toHaveCount(2);
  for (const card of await page.locator('.news-card').all())
    await expect(card).toHaveClass(/tone-negative/);
  await expect(page.getByTestId('news-marker')).toHaveCount(3);
  await expect(page.locator('.story-content h3')).toContainText('Cloud demand');
  await page.getByRole('spinbutton', { name: 'Minimum importance score' }).fill('90');
  await expect(page.locator('.news-card')).toHaveCount(0);
  await page.getByRole('spinbutton', { name: 'Minimum importance score' }).fill('');
  await page.getByRole('combobox', { name: 'Sentiment filter' }).selectOption('pending');
  await expect(page.locator('.news-card')).toHaveCount(1);
  await expect(page.locator('.news-card').getByTestId('news-sentiment')).toHaveText('Analyzing');
  await page.getByRole('combobox', { name: 'Sentiment filter' }).selectOption('all');
  await expect(page.locator('.news-card')).toHaveCount(7);
});

test('right article and AI panels start half-and-half, drag within bounds and preserve the split across collapse and ticker changes', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  const detail = page.locator('#news-details-panel'),
    ai = page.locator('#ai-assistant-panel');
  const splitter = page.getByRole('separator', {
    name: 'Resize article and AI panels',
    exact: true,
  });
  await expect(splitter).toHaveAttribute('aria-valuenow', '50');
  const initialDetail = (await detail.boundingBox())!,
    initialAI = (await ai.boundingBox())!;
  expect(Math.abs(initialDetail.height - initialAI.height)).toBeLessThan(2);
  const handle = (await splitter.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 100);
  await page.mouse.up();
  const resized = (await detail.boundingBox())!.height;
  expect(resized).toBeGreaterThan(initialDetail.height + 90);
  expect((await ai.boundingBox())!.height).toBeLessThan(initialAI.height - 90);
  await expect(page.locator('.right-column')).not.toHaveClass(/is-resizing/);
  const ratio = await splitter.getAttribute('aria-valuenow');
  await page.getByRole('button', { name: 'Collapse AI assistant', exact: true }).click();
  await expect(splitter).toHaveCount(0);
  expect((await detail.boundingBox())!.height).toBeGreaterThan(resized + 100);
  await page.getByRole('button', { name: 'Expand AI assistant', exact: true }).click();
  await expect(splitter).toHaveAttribute('aria-valuenow', ratio!);
  expect(Math.abs((await detail.boundingBox())!.height - resized)).toBeLessThan(2);
  await page.getByRole('button', { name: 'Select NVDA', exact: true }).click();
  await expect(splitter).toHaveAttribute('aria-valuenow', ratio!);
  await splitter.focus();
  await splitter.press('Home');
  expect((await detail.boundingBox())!.height).toBeGreaterThanOrEqual(199);
  await splitter.press('End');
  expect((await ai.boundingBox())!.height).toBeGreaterThanOrEqual(199);
  await splitter.press('Enter');
  await expect(splitter).toHaveAttribute('aria-valuenow', '50');
});

test('right split supports keyboard adjustment and double-click reset on narrow screens without overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?demo=1');
  const splitter = page.getByTestId('research-splitter');
  await expect(splitter).toHaveAttribute('aria-valuenow', '50');
  const detail = page.locator('#news-details-panel'),
    ai = page.locator('#ai-assistant-panel');
  const initial = (await detail.boundingBox())!;
  expect(Math.abs(initial.height - (await ai.boundingBox())!.height)).toBeLessThan(2);
  await splitter.focus();
  await splitter.press('ArrowDown');
  await expect(splitter).toHaveAttribute('aria-valuenow', '55');
  expect((await detail.boundingBox())!.height).toBeGreaterThan(initial.height + 30);
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute('aria-valuenow', '50');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('article reading starts with the headline and visible source summary before timestamps and metrics', async ({
  page,
}) => {
  await page.goto('/?demo=1');
  await page.locator('[data-news-id="AMZN-6"] .news-title').click();
  const detail = page.getByTestId('news-details-content');
  expect(
    await detail.evaluate((el) =>
      Array.from(el.children).map((child) => child.className || child.tagName.toLowerCase()),
    ),
  ).toEqual([
    'story-intro',
    'h3',
    'story-text',
    'story-context',
    'story-publication',
    'story-publisher',
    'story-metrics story-facts',
  ]);
  await expect(detail.getByRole('heading', { name: 'Source summary', exact: true })).toBeVisible();
  await expect(detail.locator('.story-text p')).toHaveText(
    'The unclassified story remains readable and has no importance score yet.',
  );
  await expect(detail.locator('.story-context')).toContainText('14:11:00 EST');
  await expect(detail.locator('.story-publication')).toContainText('14:10:00 EST');
  await expect(detail.locator('.story-metrics .news-sentiment')).toHaveText('Analyzing');
  await expect(detail.locator('.importance-value')).toHaveText('Unscored');
  await page.getByRole('button', { name: 'Switch language' }).click();
  await expect(detail.getByRole('heading', { name: '来源摘要', exact: true })).toBeVisible();
  await expect(detail.locator('.story-intro')).toHaveText('选择新闻标题，在此阅读详细内容。');
  await expect(detail.locator('.story-metrics')).toContainText('分析中');
  await expect(detail.locator('dt')).toContainText(['重要性评分']);
  await expect(page.getByRole('spinbutton', { name: '最低重要性评分' })).toBeVisible();
  await expect(page.locator('.card-importance').first()).toContainText('重要性');
  await expect(detail.locator('.importance-value')).toHaveText('待评分');
});
test('live range follows the selected ticker and span after sparkline data loads', async ({
  page,
}) => {
  await liveRoutes(page);
  await page.goto('/');
  await expect(page.getByText('Views synchronized', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Expand market data', exact: true }).click();
  const rows = page.locator('.market-sidebar tbody tr');
  // The live fixture has two sessions in 5D and one in the off-screen sparkline.
  await expect(rows).toHaveCount(156);
  await page.getByRole('button', { name: 'Select NVDA', exact: true }).click();
  await expect(page.locator('.market-sidebar caption')).toContainText('NVDA');
  await expect(page.getByText('Views synchronized', { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(156);
  await page.getByRole('button', { name: '1D', exact: true }).click();
  await expect(rows).toHaveCount(78);
  await page.getByRole('button', { name: '5D', exact: true }).click();
  await expect(rows).toHaveCount(156);
});

test('v3 analysis separates facts from hypotheses and shows evidence boundaries in both languages', async ({
  page,
}) => {
  await liveRoutes(page);
  await page.route('**/api/assistant/analyze', (route) =>
    route.fulfill({
      json: {
        text: 'Conclusion. Reported event. Possible path. Headline only.',
        card: {
          synthesis: 'The early move faded; attribution remains limited.',
          event: 'The publisher reports a regional business change.',
          mechanism: 'If confirmed, regional demand expectations could change.',
          caveat: 'Only the headline was read; business materiality is unverified.',
          reaction: 'The observed early decline did not persist in the later window.',
          consistency: {
            verdict: 'unclear',
            explanation: 'The later return is too small to identify a direction.',
          },
          confounders: [],
          strength: { level: 'weak', reason: 'Headline evidence and an unclear later move.' },
          watch: ['Check an official clarification before treating the report as confirmed.'],
        },
        signals: {
          publisher: 'Example Publisher',
          published_at: '2026-11-23T11:31:00Z',
          url: null,
          polarity: 'positive',
          confidence: 0.51,
          importance: 74,
          evidence_scope: 'headline',
        },
      },
    }),
  );
  await page.goto('/');
  await page.locator('[data-news-id="AMZN-2"] .ask-link').click();
  const card = page.locator('.event-card');
  await expect(card).toBeVisible();
  await expect(card.locator('h4')).toHaveText([
    'Core conclusionAttribution: Limited',
    '1 · Event interpretation',
    '2 · Market evidence',
    '3 · Event–price cross-checkUnclear',
    '4 · Limits and risks',
    '5 · What to verify next',
  ]);
  await expect(card.locator('.transmission')).toContainText('Possible transmission · hypothesis');
  await expect(card.locator('.analysis-boundary')).toContainText(
    'business materiality is unverified',
  );
  await expect(card.locator('.evidence-scope')).toHaveText('Headline only · body not read');
  await expect(card.locator('.signal')).toHaveText('No clear tendency 51.0%');
  await expect(card.locator('.signal')).not.toHaveClass(/up|down/);
  await expect(card).toContainText('other market drivers may still exist');
  await expect(card.locator('.reaction-tile')).toHaveCount(0);
  await page.getByRole('button', { name: 'Switch language' }).click();
  await expect(card.getByRole('heading', { name: '一、事件解读' })).toBeVisible();
  await expect(card.locator('.evidence-scope')).toHaveText('仅标题证据 · 未读正文');
  await expect(card.locator('.strength-badge')).toHaveText('归因证据：有限');
  await expect(card.locator('.event-tags')).toContainText('重要性 74/100');
  await card.getByRole('button', { name: '重新生成' }).click();
  await expect(page.locator('.event-card')).toHaveCount(2);
});
