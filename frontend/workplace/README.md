# Linked research workplace

A runnable React 19 / TypeScript / Tailwind 4 / Lightweight Charts 5.3 frontend framework for JevMarket. Default: **light glass**, with persistent dark mode and English/Chinese controls.

The Cloud Run image serves the linked workspace at `/` and `/workplace/` behind the reader’s existing sign-in. The original reader remains at `/insight/`. The Docker build uses the locked frontend packages and copies only the production build into nginx. Search by company and publisher links require the corresponding VM web update. Calendar alignment, scored markers and assistant responses depend on the optional APIs below.

## 1. Layout and ownership

```text
┌────────────────────── Header · ticker / mode / locale / theme ───────────────────────┐
│ Watchlist       │ Price chart + volume │ Collapsible market data │ News details     │
│ Search / add    │                       │ Visible-window OHLCV    │ Group navigation │
│ Price/sparkline │ News list below chart (order / score filters)  │ Prominent Ask AI │
│                 │ Resizable / collapsible                         │ AI assistant     │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

`WorkplaceProvider` owns the only active ticker. Switching it updates the chart, news, table, assistant context and highlighted watchlist row together. Market data requests are cancelled on ticker or range changes. Pending Ask AI requests finish in the original ticker’s chat, even while another ticker is open. Switching between live and demo data cancels pending analysis. The chart itself owns its imperative chart instance. `ResizeObserver` follows sidebar/list and viewport size; visible time ranges flow back into shared state. The news list below the chart highlights out-of-window stories and optionally filters to the chart window; the market data sidebar always follows that window. News filters are strict and do not reveal hidden stories just because they are selected. Persistent details remain independent of transient hover.

## 2. Types and modules

- `src/types.ts`: `StockTicker`, `CandleData`, `NewsItem`, `AlignedNewsItem`, authoritative `TradingSession`, `AnalysisContext` and injectable `AnalysisClient`.
- `src/store.tsx`: Context + reducer, ticker/range/window/hover/news-panel/market-panel/theme/locale state and per-stock conversations.
- `src/alignment.ts`: pure calendar alignment, score filtering, grouping and gap-preserving aggregation.
- `src/api.ts`, `src/data.ts`: existing scoped API adapters, 15-second sequential polling, hidden-tab pause, abortable requests, incremental bar merging and bounded watchlist chart requests.
- `src/components/ChartPanel.tsx`: native Lightweight Charts canvas, separate volume pane, real-time last-bar updates, historical correction fallback, preserved zoom, NY time axis, score-filtered grouped event overlay and glass preview.
- `Watchlist.tsx`: debounced ticker/company search, keyboard selection, add/duplicate/error feedback and global selection after addition; real bars drive each SVG sparkline; color compares latest close to the previous session close, not invented trends.
- `NewsFeed.tsx`: high/low/unscored stories remain readable; chart-to-feed hover locates the card; feed-to-chart hover moves the real crosshair even without a high-importance marker.
- `MarketDataSidebar.tsx`: collapsible OHLCV table immediately to the right of the chart, newest bars first, restricted to the visible chart window. Collapsed by default to preserve plot width; it shows real minute aggregates, not individual trades.
- `NewsDetails.tsx`: persistent right-column selection, complete source summary, original and reflected times, score/confidence, same-candle group navigation and a prominent Ask AI action. The current backend provides source summaries, not full publisher articles; the UI labels that content accurately.
- `news.ts` / `NewsFeed.tsx`: publication ascending/descending, optional inclusive minimum importance score, optional chart-window filter, empty state and pointer/keyboard height control. Blank score includes unscored news; an entered threshold excludes unscored news. List filters do not alter the chart marker thresholds.
- `AssistantPanel.tsx`, `context.ts`: news-to-chat action, exact context snapshot, abort handling and explicit unconfigured-service states.

## 3. News alignment

`alignNewsToTradingCandle(news, candles, calendar)` preserves the original UTC timestamp and returns a separate aligned timestamp. Existing bars own half-open intervals `[time,endTime)`; an exact opening belongs to that bar. A missing minute during a known regular session stays unmarked. Pre-market, after-hours, weekend and holiday news uses the next scheduled session, then its first **received** bar. If that first received bar is later than the opening, the UI labels it as a next-available candle instead of claiming it was the open. An opening without received bars stays pending. Calendar-provided UTC instants handle DST and early closes; the client never hardcodes 09:30 UTC offsets or invents weekday sessions.

Completed news with an aligned candle produces a marker at 71 or above for Jev and 75 or above for historical Gemini or unspecified models. Confidence is not importance. Missing importance stays null and is not replaced by a sentiment probability. Several eligible stories at the same candle share one marker and are browsed newest first. Low-importance and unscored news remains in the feed.

## 4. Run and verify

```sh
cd frontend/workplace
npm ci
npm run dev
# Open http://127.0.0.1:5180/?demo=1 for explicit, deterministic DEMO DATA.
# Open http://127.0.0.1:5180/ for the real API adapter.
npm test
npm run build
npx playwright install chromium
CI=1 npm run test:e2e
```

The demo contains manufactured prices, headlines, calendar entries and importance scores for interaction testing. Its AI response is a prepared demonstration, clearly labeled **not model output**. Demo data is never used as a live fallback. The live client uses same-origin endpoints; Vite forwards `/api` to `JEV_API_ORIGIN` (default `http://127.0.0.1:8765`). In production serve `dist/` from the authenticated reader origin; preserve its identity/authentication boundary and proxy the API on the same origin. Keep TradingView attribution/notice when distributing the build.

Manual checks: select NVDA and confirm all panels switch. Hover Monday's grouped event: a noninteractive compact tooltip appears and disappears on leave; it does not open details. Click the marker and use Next story in the right detail panel to reach the Saturday story; its publication remains Saturday while the mapped time is Monday open. Its Ask AI button injects the selected story. Change time order, set minimum importance to 85 and then 95, clear it, and check the empty/unscored states. Hover a low-importance news card and observe the crosshair. Expand market data beside the chart, zoom/pan and check rows; collapse it and verify the chart regains width. Collapse the news list to expand chart height, or resize the list using the separator/arrow keys. Ask AI on a story, switch ticker while analysis runs and confirm no answer leaks into the other stock. Toggle dark mode and reload. Test a 390px viewport.

## Backend integration

The [Python API](../../src/jevmarket/dashboard/web.py) covers revision-level Jev importance, source summaries, historical Gemini summaries, the authenticated Alpaca calendar and Ask AI. Live mode consumes these alongside quotes, chart deltas, stock search and watchlist updates. The assistant sends `AnalysisContext` with `X-Jev-Action: analyze` and expects `{text}`. Keep provider credentials on the VM. Disabling Gemini makes Ask AI unavailable while Jev continues scoring. No historical similarity feed is connected.

### Watchlist acceptance checks

Search `Tesla`, use Arrow Down + Enter to add TSLA, confirm all views switch together, then reload the demo to confirm membership persists. Searching an existing member shows Added and selects it without another mutation. In live mode, verify one `PUT /api/watchlist/TSLA` with the action header, a fresh quotes read and a full news snapshot. Invalid symbols, limit errors and provider outages stay distinct; delayed older search results cannot replace a newer query.

### Source metadata and uncertainty

The backend now exposes nullable `publisher` / `url` in both news snapshots and deltas, including legacy provider-object fallback. Cards show the full source title, publisher, original publication, matched symbols and an Updated badge when the source revision is later. Details show precise New York publication/revision timestamps and untruncated source summary; missing source summaries explicitly say unavailable, without borrowing the title or AI text. The publisher article action opens a validated absolute HTTP(S) URL in a new tab with noopener/noreferrer, alongside Ask AI. No full-text collection was added.

`WEAK_SENTIMENT_THRESHOLD = 0.55` is presentation-only: completed low-confidence labels use muted No clear tendency; pending/review suppress stale direction/confidence. The original polarity stays intact. Missing metadata works with older backends. Demo publisher is clearly JevMarket Demo and its article URL stays null; valid publisher links and edge cases are exercised against browser test API fixtures.

### Reference-style news presentation

News cards follow the supplied reading reference: matched symbols/publication/source in the metadata line, complete bold headline, sentiment with confidence and a single Reading indicator, plus importance score and Ask AI. Completed positive/negative items receive subtle green/red surfaces and a left accent; selection has a blue outline. Cards omit the summary and alignment explanation, which belong in the reading pane. Uncertain/pending items retain muted styling.

The reading pane orders the reading hint, full title, visible Source summary heading and complete source summary first; revision/publication/source context follows, then separate Sentiment / Jev Confidence / Importance score metrics. A distinct AI summary appears below the metrics when available. A correction clears the previous revision’s score and AI summary. The source link and prominent AI deep analysis action remain available. The sentiment dropdown composes with time order, minimum importance and visible-window filtering, without changing chart marker eligibility or the selected story. Missing real importance scores remain Unscored.

### Adjustable article / AI height

`ResearchPanels.tsx` gives the right column a default 50/50 vertical split. Drag the center handle with a pointer or touch; Arrow Up/Down changes the article share by 5 percentage points (Shift: 10), Home/End selects the usable boundaries, and Enter/double-click resets to 50/50. Both panels keep independent scrolling, with a 200px minimum while space permits. Collapse/reopen and ticker changes retain the current ratio during the session; reload starts at 50/50. The narrow layout stacks both panels and exposes the same handle.

### News deep analysis v3

Event cards lead with a core conclusion and attribution strength, then separate the reported event from conditional business transmission. Market tiles remain server-calculated. The event-price cross-check, retrieved alternatives, a specific evidence boundary and observable follow-ups complete the brief. `mechanism` and `caveat` are required from the new model contract but optional in the frontend for old-server compatibility. Server `signals.evidence_scope` distinguishes headline-only from source-summary evidence; neither implies the model read the full article. Demo answers remain clearly labelled prepared examples.
