import { expect, test, type Page } from '@playwright/test';

// A full week followed by Monday. Cursor versions count fixture minutes.
const sessions = [
  '2026-11-30',
  '2026-12-01',
  '2026-12-02',
  '2026-12-03',
  '2026-12-04',
  '2026-12-07',
];
const minutes = sessions.flatMap((day) =>
  Array.from({ length: 390 }, (_, i) => [
    new Date(Date.parse(day + 'T14:30:00Z') + i * 60000).toISOString(),
    100,
    101,
    99,
    100,
    10,
    day,
  ]),
);

async function openChart(page: Page, start: 'Friday' | 'Monday' = 'Monday') {
  await page.clock.install();
  let version = 5 * 390 + (start === 'Monday' ? 1 : 0);
  await page.route('**/api/quotes', (r) =>
    r.fulfill({ json: { quotes: [{ symbol: 'AMZN', price: 100, change: 0, at: null }] } }),
  );
  await page.route('**/api/calendar', (r) => r.fulfill({ json: { sessions: [] } }));
  await page.route('**/api/news*', (r) =>
    r.fulfill({ json: { items: [], cursor: 0, more: false } }),
  );
  await page.route('**/api/chart?**', (r) => {
    const query = new URL(r.request().url()).searchParams;
    const after = query.get('after');
    const days = sessions.slice(0, Math.ceil(version / 390)).slice(-5);
    return r.fulfill({
      json: {
        rows: minutes.slice(
          after === null ? sessions.indexOf(days[0]) * 390 : Number(after),
          version,
        ),
        sessions: days,
        version,
        reset: after === null,
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Expand market data' }).click();
  const rows = page.locator('.market-sidebar tbody tr');
  await expect(rows).toHaveCount(start === 'Monday' ? 313 : 390);
  const advance = async (minuteCount: number, latest: string) => {
    const cursor = version;
    version += minuteCount;
    const response = page.waitForResponse(
      (r) =>
        r.url().includes('/api/chart?') &&
        new URL(r.url()).searchParams.get('after') === String(cursor),
    );
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await response;
    await expect(page.locator('.ohlc time')).toContainText(latest);
    // Let any animated scroll finish before comparing the visible timestamps.
    await page.clock.runFor(600);
  };
  return { rows, advance };
}

test('5D keeps all five sessions visible as Monday fills, just like a reload', async ({ page }) => {
  const { rows, advance } = await openChart(page);
  await advance(389, '15:55');
  await expect(rows).toHaveCount(390);
  await expect(rows.last()).toContainText('Dec 1, 09:30');
  const times = await rows.locator('time').allTextContents();
  await page.reload();
  await page.getByRole('button', { name: 'Expand market data' }).click();
  await expect(rows).toHaveCount(390);
  expect(await rows.locator('time').allTextContents()).toEqual(times);
});

test('5D respects a manual zoom and pan until Fit resumes full-range updates', async ({ page }) => {
  const { rows, advance } = await openChart(page);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(() => rows.count()).toBeLessThan(313);
  const oldest = rows.last().locator('time');
  const first = await oldest.innerText();
  await page.getByRole('button', { name: 'Pan earlier' }).click();
  await expect(oldest).not.toHaveText(first);
  const beforeUpdate = await rows.locator('time').allTextContents();
  await advance(194, '12:40');
  expect(await rows.locator('time').allTextContents()).toEqual(beforeUpdate);
  await page.getByRole('button', { name: 'Fit chart' }).click();
  await expect(rows).toHaveCount(351);
  await advance(195, '15:55');
  await expect(rows).toHaveCount(390);
});

test('5D keeps zoomed dates in place when the oldest session rolls off', async ({ page }) => {
  const { rows, advance } = await openChart(page, 'Friday');
  const zoom = page.getByRole('button', { name: 'Zoom in' });
  for (let i = 0; i < 3; i++) {
    const count = await rows.count();
    await zoom.click();
    await expect.poll(() => rows.count()).toBeLessThan(count);
  }
  const beforeOpen = await rows.locator('time').allTextContents();
  await advance(1, 'Dec 7, 09:30');
  await expect(rows.locator('time')).toHaveText(beforeOpen);
  await advance(389, 'Dec 7, 15:55');
  await expect(rows.locator('time')).toHaveText(beforeOpen);
});
