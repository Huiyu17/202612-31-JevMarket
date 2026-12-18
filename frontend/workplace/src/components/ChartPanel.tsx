import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
  type WhitespaceData,
  type CandlestickData as TVCandle,
} from 'lightweight-charts';
import { useWorkplace } from '../store';
import { NewsSentiment } from './NewsSentiment';
import { nyTime, percent, price, volume } from '../format';
import type { AlignedNewsItem, CandleData, ChartMarker } from '../types';

const RIGHT_OFFSET = 5;

interface Props {
  candles: CandleData[];
  markers: ChartMarker[];
  news: AlignedNewsItem[];
  priorCloses: Record<string, number | null>;
  loading: boolean;
}
interface MarkerPosition {
  time: number;
  x: number;
}
export function ChartPanel({ candles, markers, news, priorCloses, loading }: Props) {
  const { state, dispatch } = useWorkplace();
  const zh = state.language === 'zh';
  const host = useRef<HTMLDivElement>(null),
    chart = useRef<IChartApi | null>(null),
    series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const closes = useRef<ISeriesApi<'Line'> | null>(null),
    volumes = useRef<ISeriesApi<'Histogram'> | null>(null);
  const previous = useRef<CandleData[]>([]),
    context = useRef('');
  const dataRef = useRef(candles);
  dataRef.current = candles;
  const markersRef = useRef(markers);
  markersRef.current = markers;
  const [positions, setPositions] = useState<MarkerPosition[]>([]),
    [hoveredBar, setHoveredBar] = useState<CandleData | null>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const group = markers.find((m) => m.time === hoverTime);
  const story = state.hoverSource === 'chart' ? group?.items[0] : undefined;
  const clearPreview = () => {
    setHoverTime(null);
    dispatch({ type: 'hover', id: null, source: null });
  };
  const updatePositions = useCallback(() => {
    const api = chart.current;
    if (!api) return;
    setPositions(
      markersRef.current.flatMap((m) => {
        const x = api.timeScale().timeToCoordinate(m.time as UTCTimestamp);
        return x === null || x < 12 || x > api.timeScale().width() - 12
          ? []
          : [{ time: m.time, x }];
      }),
    );
  }, []);
  useEffect(() => {
    if (!host.current) return;
    const api = createChart(host.current, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#64748b',
        fontFamily: 'Inter,system-ui',
        fontSize: 11,
        panes: {
          separatorColor: 'rgba(148,163,184,.15)',
          separatorHoverColor: 'rgba(148,163,184,.25)',
        },
      },
      grid: {
        vertLines: { color: 'rgba(148,163,184,.10)' },
        horzLines: { color: 'rgba(148,163,184,.14)' },
      },
      rightPriceScale: { borderColor: 'rgba(148,163,184,.14)' },
      timeScale: {
        borderColor: 'rgba(148,163,184,.14)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: RIGHT_OFFSET,
        lockVisibleTimeRangeOnResize: true,
        tickMarkFormatter: (time: Time, type: number) =>
          typeof time === 'number'
            ? new Intl.DateTimeFormat(
                'en-US',
                type <= 2
                  ? { timeZone: 'America/New_York', month: 'short', day: 'numeric' }
                  : {
                      timeZone: 'America/New_York',
                      hour: '2-digit',
                      minute: '2-digit',
                      hourCycle: 'h23',
                    },
              ).format(time * 1000)
            : String(time),
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#94a3b8', labelBackgroundColor: '#475569' },
        horzLine: { color: '#94a3b8', labelBackgroundColor: '#475569' },
      },
      localization: {
        timeFormatter: (time: Time) => (typeof time === 'number' ? nyTime(time) : String(time)),
      },
    });
    chart.current = api;
    series.current = api.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#ef4444',
      wickUpColor: '#10b981',
      wickDownColor: '#ef4444',
      borderVisible: false,
      priceLineVisible: false,
    });
    series.current.priceScale().applyOptions({ scaleMargins: { top: 0.18, bottom: 0.08 } });
    closes.current = api.addSeries(LineSeries, {
      lineVisible: false,
      pointMarkersVisible: true,
      pointMarkersRadius: 2,
      color: '#64748b',
      priceLineVisible: false,
      lastValueVisible: false,
    });
    volumes.current = api.addSeries(
      HistogramSeries,
      {
        priceFormat: { type: 'volume' },
        color: '#10b981',
        priceLineVisible: false,
        lastValueVisible: false,
      },
      1,
    );
    api.panes()[0].setStretchFactor(4);
    api.panes()[1].setStretchFactor(1);
    const rangeChanged = () => {
      const range = api.timeScale().getVisibleRange();
      dispatch({
        type: 'window',
        window:
          range && typeof range.from === 'number' && typeof range.to === 'number'
            ? { from: range.from, to: range.to }
            : null,
      });
      updatePositions();
    };
    api.timeScale().subscribeVisibleTimeRangeChange(rangeChanged);
    api.timeScale().subscribeVisibleLogicalRangeChange(updatePositions);
    api.subscribeCrosshairMove((param) =>
      setHoveredBar(
        typeof param.time === 'number'
          ? dataRef.current.find((b) => b.time === param.time) || null
          : null,
      ),
    );
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      if (width > 0 && height > 0) {
        api.resize(width, height);
        updatePositions();
      }
    });
    observer.observe(host.current);
    return () => {
      observer.disconnect();
      api.remove();
      chart.current = null;
      series.current = null;
      closes.current = null;
      volumes.current = null;
      previous.current = [];
      context.current = '';
    };
  }, [dispatch, updatePositions]);
  useEffect(() => {
    chart.current?.applyOptions({
      layout: { textColor: state.theme === 'light' ? '#64748b' : '#94a3b8' },
      grid: {
        vertLines: {
          color: state.theme === 'light' ? 'rgba(148,163,184,.10)' : 'rgba(148,163,184,.06)',
        },
        horzLines: { color: 'rgba(148,163,184,.12)' },
      },
    });
  }, [state.theme]);
  useEffect(() => {
    const api = chart.current,
      s = series.current,
      v = volumes.current,
      c = closes.current;
    if (!api || !s || !v || !c) return;
    const key = state.activeTicker + '/' + state.span,
      isNew = context.current !== key || previous.current.length === 0;
    const toCandle = (b: CandleData): TVCandle | WhitespaceData =>
      b.open === null || b.high === null || b.low === null
        ? { time: b.time as UTCTimestamp }
        : { time: b.time as UTCTimestamp, open: b.open, high: b.high, low: b.low, close: b.close };
    const toVolume = (b: CandleData) =>
      b.volume === null
        ? { time: b.time as UTCTimestamp }
        : {
            time: b.time as UTCTimestamp,
            value: b.volume,
            color:
              b.open !== null && b.close < b.open ? 'rgba(239,68,68,.42)' : 'rgba(16,185,129,.42)',
          };
    const toClose = (b: CandleData) =>
      b.open === null
        ? { time: b.time as UTCTimestamp, value: b.close }
        : { time: b.time as UTCTimestamp };
    const old = previous.current,
      logical = api.timeScale().getVisibleLogicalRange(),
      followDay = state.span === '1D' && api.timeScale().scrollPosition() < 8;
    // Fit spans the old candles plus the right margin. Check before updates move the
    // scale, allowing for fractional logical indices after a resize.
    const keepFitted =
      state.span === '5D' &&
      logical &&
      Math.round(logical.from) === 0 &&
      Math.round(logical.to) === old.length - 1 + RIGHT_OFFSET;
    const canUpdate =
      !isNew &&
      old.length > 0 &&
      candles.length >= old.length &&
      old.slice(0, -1).every((b, i) => JSON.stringify(b) === JSON.stringify(candles[i]));
    if (canUpdate) {
      for (const b of candles.slice(old.length - 1)) {
        s.update(toCandle(b));
        v.update(toVolume(b));
        c.update(toClose(b));
      }
    } else {
      s.setData(candles.map(toCandle));
      v.setData(candles.map(toVolume));
      c.setData(candles.map(toClose));
    }
    if (isNew || (keepFitted && candles.length !== old.length)) api.timeScale().fitContent();
    else if (followDay && candles.length > old.length) api.timeScale().scrollToRealTime();
    else if (logical) {
      // Logical indices restart at zero when a session leaves 5D. Keep the
      // same dates under a manual zoom, clamping at the first remaining bar.
      const removed =
        state.span === '5D' && old[0]?.time !== candles[0]?.time
          ? old.findIndex((bar) => bar.time === candles[0]?.time)
          : 0;
      const shift = removed > 0 ? Math.min(removed, Math.max(0, logical.from)) : 0;
      api.timeScale().setVisibleLogicalRange({
        from: logical.from - shift,
        to: logical.to - shift,
      });
    }
    if (isNew) {
      setHoverTime(null);
      setHoveredBar(null);
    }
    previous.current = candles;
    context.current = key;
    updatePositions();
  }, [candles, state.activeTicker, state.span, updatePositions]);
  useEffect(() => updatePositions(), [markers, updatePositions]);
  useEffect(() => {
    if (state.hoverSource === 'chart') return;
    const hovered = news.find((n) => n.id === state.hoveredNewsId);
    const bar = dataRef.current.find((b) => b.time === hovered?.aligned_at);
    if (bar && series.current && chart.current) {
      const api = chart.current,
        index = api.timeScale().timeToIndex(bar.time as UTCTimestamp),
        range = api.timeScale().getVisibleLogicalRange();
      if (index !== null && range && (index < range.from || index > range.to)) {
        const half = (range.to - range.from) / 2;
        api.timeScale().setVisibleLogicalRange({ from: index - half, to: index + half });
      }
      api.setCrosshairPosition(bar.close, bar.time as UTCTimestamp, series.current);
      setHoveredBar(bar);
    } else {
      chart.current?.clearCrosshairPosition();
      setHoveredBar(null);
    }
  }, [state.hoveredNewsId, state.hoverSource, news]);
  // Low-importance stories may have no marker. The parent renders a pulse via its aligned candle too.
  const latest = hoveredBar || candles.at(-1),
    change =
      latest && priorCloses[latest.session]
        ? (latest.close / priorCloses[latest.session]! - 1) * 100
        : null;
  const anchorX = positions.find((p) => p.time === hoverTime)?.x || 40;
  const popupLeft = Math.max(12, Math.min(anchorX + 14, (host.current?.clientWidth || 600) - 290));
  const activeGroup = new Set(
    markers
      .filter((m) =>
        m.items.some((n) => n.id === state.hoveredNewsId || n.id === state.selectedNewsId),
      )
      .map((m) => m.time),
  );
  return (
    <section
      className="chart-panel panel"
      aria-label={zh ? '价格图表' : 'Price chart'}
      onKeyDown={(e) => {
        if (e.key === 'Escape') clearPreview();
      }}
    >
      <div className="chart-top flex items-center justify-between gap-3">
        <div>
          <span className="eyebrow">{zh ? '市场视图' : 'MARKET VIEW'}</span>
          <h1>
            {state.activeTicker} <span>{zh ? '价格走势' : 'Price history'}</span>
          </h1>
        </div>
        <div className="segmented">
          {(['1D', '5D'] as const).map((span) => (
            <button
              key={span}
              aria-pressed={state.span === span}
              onClick={() => dispatch({ type: 'span', span })}
            >
              {span}
            </button>
          ))}
        </div>
      </div>
      <div className="ohlc tabular-nums" aria-label={zh ? 'K线行情' : 'Candle data'}>
        {latest ? (
          <>
            <time>{nyTime(latest.time)}</time>
            <span>O {price(latest.open)}</span>
            <span>H {price(latest.high)}</span>
            <span>L {price(latest.low)}</span>
            <span>C {price(latest.close)}</span>
            <span className={change !== null && change < 0 ? 'negative' : 'positive'}>
              {percent(change)}
            </span>
            <span>Vol {volume(latest.volume)}</span>
          </>
        ) : (
          <span>
            {loading
              ? zh
                ? '加载行情…'
                : 'Loading market data…'
              : zh
                ? '暂无行情'
                : 'No market data'}
          </span>
        )}
      </div>
      <div className="chart-toolbar">
        <span>{zh ? '5分钟 · IEX · 美元' : '5 min · IEX · USD'}</span>
        <div className="flex gap-1">
          <button
            aria-label="Zoom in"
            onClick={() => {
              const api = chart.current,
                r = api?.timeScale().getVisibleLogicalRange();
              if (api && r) {
                const d = (r.to - r.from) * 0.15;
                api.timeScale().setVisibleLogicalRange({ from: r.from + d, to: r.to - d });
              }
            }}
          >
            ＋
          </button>
          <button
            aria-label="Zoom out"
            onClick={() => {
              const api = chart.current,
                r = api?.timeScale().getVisibleLogicalRange();
              if (api && r) {
                const d = (r.to - r.from) * 0.2;
                api.timeScale().setVisibleLogicalRange({ from: r.from - d, to: r.to + d });
              }
            }}
          >
            −
          </button>
          <button
            aria-label="Pan earlier"
            onClick={() => {
              const api = chart.current,
                r = api?.timeScale().getVisibleLogicalRange();
              if (api && r) {
                const d = (r.to - r.from) * 0.2;
                api.timeScale().setVisibleLogicalRange({ from: r.from - d, to: r.to - d });
              }
            }}
          >
            ←
          </button>
          <button aria-label="Fit chart" onClick={() => chart.current?.timeScale().fitContent()}>
            {zh ? '重置' : 'Fit'}
          </button>
        </div>
      </div>
      <div
        className="chart-canvas-wrap"
        data-hover-at={
          state.hoverSource === 'feed'
            ? news.find((n) => n.id === state.hoveredNewsId)?.aligned_at
            : undefined
        }
        onMouseLeave={() => {
          setHoveredBar(null);
        }}
      >
        <div ref={host} className="chart-canvas" data-testid="chart-canvas" />
        <div className="marker-rail" aria-label={zh ? '重要新闻节点' : 'Important news markers'}>
          {positions
            .filter((position) => markers.some((m) => m.time === position.time))
            .map((position) => {
              const marker = markers.find((m) => m.time === position.time)!;
              return (
                <button
                  key={position.time}
                  className={
                    'event-marker ' +
                    (activeGroup.has(position.time) ? 'is-active ' : '') +
                    (marker.items[0].polarity || 'neutral')
                  }
                  style={{ left: position.x }}
                  aria-label={(zh ? '新闻节点' : 'News marker') + ' · ' + marker.items.length}
                  data-testid="news-marker"
                  aria-describedby={
                    story && hoverTime === position.time ? 'marker-news-tooltip' : undefined
                  }
                  onMouseEnter={() => {
                    setHoverTime(position.time);
                    dispatch({ type: 'hover', id: marker.items[0].id, source: 'chart' });
                  }}
                  onMouseLeave={clearPreview}
                  onBlur={clearPreview}
                  onFocus={() => {
                    setHoverTime(position.time);
                    dispatch({ type: 'hover', id: marker.items[0].id, source: 'chart' });
                  }}
                  onClick={() => {
                    setHoverTime(null);
                    dispatch({ type: 'hover', id: null, source: null });
                    dispatch({ type: 'select', id: marker.items[0].id });
                  }}
                >
                  {marker.items.length}
                </button>
              );
            })}
        </div>
        {story && (
          <div
            id="marker-news-tooltip"
            className="event-tooltip glass"
            role="tooltip"
            aria-label={zh ? '新闻简要预览' : 'News preview'}
            style={{ left: popupLeft, top: 36 }}
          >
            <span className="eyebrow">
              {zh ? '新闻' : 'NEWS'} · {group!.items.length} {zh ? '条' : 'stories'}
            </span>
            <strong>{story.title}</strong>
            <div>
              <NewsSentiment news={story} zh={zh} />
            </div>
            <time>{nyTime(story.published_at)}</time>
            <small>
              {zh ? '点击节点，在右侧查看详情' : 'Click marker to read details on the right'}
            </small>
          </div>
        )}
      </div>
      <div className="chart-caption">
        <span>
          {zh
            ? '滚动缩放 · 拖拽平移 · 时间为纽约时间'
            : 'Scroll to zoom · Drag to pan · New York time'}
        </span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          Charts by TradingView
        </a>
      </div>
    </section>
  );
}
