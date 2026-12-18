import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useWorkplace } from '../store';

const HANDLE_HEIGHT = 12;
const MIN_PANEL_HEIGHT = 200;

/** A vertical split keeps the user's ratio across ticker changes and AI collapse/reopen. */
export function ResearchPanels({
  details,
  assistant,
}: {
  details: ReactNode;
  assistant: ReactNode;
}) {
  const { state } = useWorkplace(),
    zh = state.language === 'zh';
  const host = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; ratio: number; available: number } | null>(null);
  const [preferredRatio, setRatio] = useState(0.5);
  const [height, setHeight] = useState(0),
    [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!host.current) return;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  const available = Math.max(1, height - HANDLE_HEIGHT);
  const minimum = height ? Math.min(0.45, MIN_PANEL_HEIGHT / available) : 0.25;
  const clamp = (value: number) => Math.max(minimum, Math.min(1 - minimum, value));
  const ratio = clamp(preferredRatio);
  const stop = () => {
    drag.current = null;
    setDragging(false);
  };
  return (
    <aside
      ref={host}
      className={
        'right-column ' +
        (!state.assistantOpen ? 'ai-collapsed ' : '') +
        (dragging ? 'is-resizing' : '')
      }
      style={{
        gridTemplateRows: state.assistantOpen
          ? `minmax(0, ${ratio}fr) ${HANDLE_HEIGHT}px minmax(0, ${1 - ratio}fr)`
          : 'minmax(0, 1fr) 72px',
      }}
    >
      {details}
      {state.assistantOpen && (
        <div
          className="research-splitter"
          role="separator"
          tabIndex={0}
          data-testid="research-splitter"
          aria-label={zh ? '调整文章详情与AI助手高度' : 'Resize article and AI panels'}
          aria-orientation="horizontal"
          aria-controls="news-details-panel ai-assistant-panel"
          aria-valuemin={Math.round(minimum * 100)}
          aria-valuemax={Math.round((1 - minimum) * 100)}
          aria-valuenow={Math.round(ratio * 100)}
          aria-valuetext={
            zh
              ? `文章详情 ${Math.round(ratio * 100)}%，AI助手 ${Math.round((1 - ratio) * 100)}%`
              : `Article ${Math.round(ratio * 100)}%, AI ${Math.round((1 - ratio) * 100)}%`
          }
          title={
            zh
              ? '拖动调整高度；双击或按 Enter 恢复各半'
              : 'Drag to resize; double-click or press Enter for 50/50'
          }
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.focus();
            drag.current = { y: e.clientY, ratio, available };
            setDragging(true);
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (drag.current)
              setRatio(
                clamp(drag.current.ratio + (e.clientY - drag.current.y) / drag.current.available),
              );
          }}
          onPointerUp={(e) => {
            stop();
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={stop}
          onLostPointerCapture={stop}
          onDoubleClick={() => setRatio(0.5)}
          onKeyDown={(e) => {
            if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter'].includes(e.key)) return;
            e.preventDefault();
            setRatio(
              e.key === 'Home'
                ? minimum
                : e.key === 'End'
                  ? 1 - minimum
                  : e.key === 'Enter'
                    ? 0.5
                    : clamp(ratio + (e.key === 'ArrowDown' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.05)),
            );
          }}
        >
          <span />
        </div>
      )}
      {assistant}
    </aside>
  );
}
