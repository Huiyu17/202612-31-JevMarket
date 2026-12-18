import { useWorkplace } from '../store';
import { inWindow } from '../alignment';
import { nyTime, price, volume } from '../format';
import type { CandleData } from '../types';

/** Received OHLCV bars, not a fabricated tick/trade tape. Follows the chart window. */
export function MarketDataSidebar({ candles }: { candles: CandleData[] }) {
  const { state, dispatch } = useWorkplace(),
    zh = state.language === 'zh';
  const visible = candles.filter((b) => inWindow(b.time, state.visibleWindow)).reverse();
  return (
    <section
      className={'market-sidebar panel ' + (state.marketOpen ? 'expanded' : 'collapsed')}
      aria-label={zh ? '市场数据' : 'Market data'}
    >
      <button
        className="market-toggle"
        aria-expanded={state.marketOpen}
        aria-controls="market-data-body"
        aria-label={
          state.marketOpen
            ? zh
              ? '收起市场数据'
              : 'Collapse market data'
            : zh
              ? '展开市场数据'
              : 'Expand market data'
        }
        onClick={() => dispatch({ type: 'market-panel', open: !state.marketOpen })}
      >
        <span aria-hidden="true">{state.marketOpen ? '›' : '‹'}</span>
        <span>{zh ? '市场数据' : 'Market data'}</span>
        {state.marketOpen && <small className="count">{visible.length}</small>}
      </button>
      <div id="market-data-body" className="market-body" hidden={!state.marketOpen}>
        <p className="market-hint">
          {zh ? '5分钟行情 · 当前图表区间' : '5 min bars · Chart window'}
        </p>
        <table>
          <caption className="sr-only">
            {state.activeTicker}{' '}
            {zh ? '当前可视区间行情' : 'market data in the visible chart window'}
          </caption>
          <thead>
            <tr>
              {(zh
                ? ['纽约时间', '收盘 / 开高低', '成交量']
                : ['New York time', 'Close / O H L', 'Volume']
              ).map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((b) => (
              <tr key={b.time}>
                <td>
                  <time>{nyTime(b.time)}</time>
                </td>
                <td>
                  <strong className={b.open !== null && b.close < b.open ? 'negative' : 'positive'}>
                    {price(b.close)}
                  </strong>
                  <small>
                    O {price(b.open)}
                    <br />H {price(b.high)} · L {price(b.low)}
                  </small>
                </td>
                <td>{volume(b.volume)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && (
          <p className="empty-state">{zh ? '当前区间暂无行情' : 'No bars in this window'}</p>
        )}
      </div>
    </section>
  );
}
