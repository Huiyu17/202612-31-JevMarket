import type { AnalysisClient, CandleData, NewsItem, StockTicker, TradingSession } from './types';
import { seconds } from './format';

// Deterministic demonstration data, explicitly labeled in the UI. Never used in live mode.
export const demoCalendar: TradingSession[] = [
  {
    date: '2026-11-20',
    open: seconds('2026-11-20T14:30:00Z'),
    close: seconds('2026-11-20T21:00:00Z'),
  },
  {
    date: '2026-11-23',
    open: seconds('2026-11-23T14:30:00Z'),
    close: seconds('2026-11-23T21:00:00Z'),
  },
];
const companies = [
  ['AMZN', 'Amazon.com', 214.35],
  ['NVDA', 'NVIDIA', 148.2],
  ['AAPL', 'Apple', 236.4],
  ['MSFT', 'Microsoft', 428.8],
  ['GOOGL', 'Alphabet', 178.6],
  ['TSLA', 'Tesla', 338.2],
  ['META', 'Meta Platforms', 612.4],
  ['NFLX', 'Netflix', 920.6],
] as const;
export const demoCharts: Record<string, CandleData[]> = {};
companies.forEach(([symbol, , base], index) => {
  const bars: CandleData[] = [];
  demoCalendar.forEach((session, day) => {
    let last = base + (day ? (index % 2 === 0 ? 1.7 : -1.7) : 0);
    for (let i = 0; i < 78; i++) {
      const trend = index % 2 === 0 ? 0.045 : -0.028;
      const close = last + Math.sin(i * 0.68 + index) * 0.28 + Math.cos(i * 0.13) * 0.16 + trend;
      bars.push({
        time: session.open + i * 300,
        endTime: session.open + (i + 1) * 300,
        session: session.date,
        open: last,
        high: Math.max(last, close) + 0.12 + Math.abs(Math.cos(i)) * 0.14,
        low: Math.min(last, close) - 0.12,
        close,
        volume: 80000 + Math.round(Math.abs(Math.sin(i * 1.7)) * 140000) + (i < 3 ? 280000 : 0),
      });
      last = close;
    }
  });
  demoCharts[symbol] = bars;
});
export const demoQuotesAll: StockTicker[] = companies.map(([symbol, name, base]) => {
  const bars = demoCharts[symbol],
    last = bars.at(-1)!;
  const previous = bars.filter((b) => b.session === demoCalendar[0].date).at(-1)!.close;
  return {
    symbol,
    name,
    price: last.close,
    previousClose: previous,
    changePercent: (last.close / previous - 1) * 100,
    updatedAt: last.time,
  };
});
export const demoQuotes = demoQuotesAll.slice(0, 5);
export const demoStockCatalog = companies.map(([symbol, name]) => ({
  symbol,
  name,
  exchange: 'NASDAQ',
}));
const headlines = [
  [
    'Cloud demand remains in focus as investors assess the next spending cycle',
    'Enterprise cloud budgets and infrastructure investment remain the focus of this sample report.',
    88,
    'positive',
    '2026-11-23T18:15:00Z',
  ],
  [
    'Analysts revisit margin expectations ahead of the holiday season',
    'This sample report reviews operating costs, margins and seasonal demand.',
    81,
    'negative',
    '2026-11-23T16:40:00Z',
  ],
  [
    'Weekend briefing: infrastructure investment and consumer demand',
    'A weekend publication, mapped to the next observed Monday opening candle.',
    94,
    'positive',
    '2026-11-21T19:20:00Z',
  ],
  [
    'Friday after-hours update on capital expenditure',
    'An after-hours publication, grouped with weekend news at Monday open.',
    79,
    'negative',
    '2026-11-20T22:10:00Z',
  ],
  [
    'Pre-market note: what to watch at the opening bell',
    'A pre-market sample publication, mapped to the same day’s first regular-session candle.',
    85,
    'positive',
    '2026-11-23T13:10:00Z',
  ],
  [
    'Routine product availability update',
    'Lower-importance coverage remains in the news feed without adding a chart marker.',
    42,
    'neutral',
    '2026-11-23T17:20:00Z',
  ],
  [
    'Regional operations update awaits analysis',
    'The unclassified story remains readable and has no importance score yet.',
    null,
    null,
    '2026-11-23T19:10:00Z',
  ],
] as const;
export const demoNews: NewsItem[] = companies.flatMap(([symbol]) =>
  headlines.map(([title, summary, score, polarity, at], index) => ({
    id: symbol + '-' + index,
    revision: 'demo-v1',
    symbols: [symbol],
    title,
    summary,
    published_at: seconds(at),
    updated_at: seconds(at) + 60,
    status: score === null ? 'pending' : 'done',
    polarity,
    confidence: score === null ? null : 0.873,
    importance_score: score,
    publisher: 'JevMarket Demo',
    url: null,
    llm_summary: score === null ? null : summary,
  })),
);
export const demoAnalysis: AnalysisClient = {
  async analyze(context, signal) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, 350);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true },
      );
    });
    if (context.mode === 'event' && context.news) {
      const zh = /[\u4e00-\u9fff]/.test(context.question);
      return {
        provenance: 'demo',
        text: 'Demo event card · ' + context.news.title,
        reaction: {
          timing: 'same_session',
          baseline: context.market.previousSessionClose,
          session: context.market.candle?.session || '',
          r_5m: null,
          r_30m: null,
          r_session: context.market.changePercent,
          session_complete: false,
          range_30m_pct: null,
          vol_ratio_30m: null,
        },
        card: {
          synthesis: zh
            ? '示例：这里会综合标题、来源、发布时间、情绪、重要性评分与价格反应，给出整体判断。'
            : 'Sample: the integrated read of headline, source, timing, sentiment, importance and price reaction.',
          event: zh
            ? '示例：所选新闻的一句话概述。'
            : 'Sample: a one-line summary of the selected story.',
          mechanism: zh
            ? '若报道所述变化得到确认，可能通过收入、成本或风险预期影响定价；具体影响仍待验证。'
            : 'If the reported change is confirmed, it could affect revenue, costs or risk expectations; its scale remains unverified.',
          caveat: zh
            ? '演示内容不代表真实归因；仅凭标题与价格方向不能建立因果关系。'
            : 'Demonstration only. A headline and a direction match cannot establish causation.',
          reaction: zh
            ? '示例数据，非模型推理。真实回答引用服务端计算的反应窗口。'
            : 'Demo data, not model output. Live answers quote the server-computed reaction window.',
          consistency: {
            verdict: 'insufficient_data',
            explanation: zh
              ? '演示模式不判断方向是否一致。'
              : 'Demo mode does not check whether sentiment and price agree.',
          },
          confounders: [],
          strength: {
            level: 'insufficient_data',
            reason: zh ? '演示数据。' : 'Demonstration only.',
          },
          watch: [
            zh ? '连接分析服务后查看真实结果' : 'Connect the analysis service for real results',
          ],
        },
      };
    }
    return {
      provenance: 'demo',
      text:
        'Demo context review · ' +
        context.ticker +
        '\n\n' +
        (context.news
          ? 'Selected headline: ' + context.news.title + '\n\n'
          : 'The current ticker and visible chart window are attached.\n\n') +
        'This is a prepared demonstration response, not an LLM forecast. The request includes the original publication time, mapped candle, price snapshot and visible time window.\n\n' +
        'A connected analysis provider should separate reported facts from hypotheses, cite its sources, and return “unavailable” when no evidence supports a historical comparison.',
    };
  },
};
