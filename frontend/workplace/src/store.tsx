import { createContext, useContext, useReducer, type Dispatch, type ReactNode } from 'react';
import type { ChatMessage, VisibleWindow } from './types';

export interface WorkplaceState {
  activeTicker: string;
  span: '1D' | '5D';
  visibleWindow: VisibleWindow | null;
  hoveredNewsId: string | null;
  hoverSource: 'chart' | 'feed' | null;
  selectedNewsId: string | null;
  newsOpen: boolean;
  marketOpen: boolean;
  newsHeight: number;
  assistantOpen: boolean;
  theme: 'light' | 'dark';
  language: 'en' | 'zh';
  chats: Record<string, ChatMessage[]>;
}
export type Action =
  | { type: 'ticker'; ticker: string }
  | { type: 'span'; span: '1D' | '5D' }
  | { type: 'window'; window: VisibleWindow | null }
  | { type: 'hover'; id: string | null; source: 'chart' | 'feed' | null }
  | { type: 'select'; id: string | null }
  | { type: 'news-panel'; open: boolean }
  | { type: 'market-panel'; open: boolean }
  | { type: 'height'; height: number }
  | { type: 'assistant'; open: boolean }
  | { type: 'theme' }
  | { type: 'language' }
  | { type: 'message'; ticker: string; message: ChatMessage }
  | { type: 'reply'; ticker: string; id: string; update: Partial<ChatMessage> };
export const initialState: WorkplaceState = {
  activeTicker: 'AMZN',
  span: '5D',
  visibleWindow: null,
  hoveredNewsId: null,
  hoverSource: null,
  selectedNewsId: null,
  newsOpen: true,
  newsHeight: 240,
  marketOpen: false,
  assistantOpen: true,
  theme: 'light',
  language: 'en',
  chats: {},
};
export function workplaceReducer(state: WorkplaceState, action: Action): WorkplaceState {
  switch (action.type) {
    case 'ticker':
      return {
        ...state,
        activeTicker: action.ticker,
        visibleWindow: null,
        hoveredNewsId: null,
        hoverSource: null,
        selectedNewsId: null,
      };
    case 'span':
      return {
        ...state,
        span: action.span,
        visibleWindow: null,
        hoveredNewsId: null,
        selectedNewsId: null,
      };
    case 'window':
      if (JSON.stringify(action.window) === JSON.stringify(state.visibleWindow)) return state;
      return { ...state, visibleWindow: action.window };
    case 'hover':
      if (state.hoveredNewsId === action.id && state.hoverSource === action.source) return state;
      return { ...state, hoveredNewsId: action.id, hoverSource: action.source };
    case 'select':
      return { ...state, selectedNewsId: action.id };
    case 'market-panel':
      return { ...state, marketOpen: action.open };
    case 'news-panel':
      return { ...state, newsOpen: action.open };
    case 'height':
      return { ...state, newsHeight: Math.max(160, Math.min(480, action.height)) };
    case 'assistant':
      return { ...state, assistantOpen: action.open };
    case 'theme':
      return { ...state, theme: state.theme === 'light' ? 'dark' : 'light' };
    case 'language':
      return { ...state, language: state.language === 'en' ? 'zh' : 'en' };
    case 'message':
      return {
        ...state,
        chats: {
          ...state.chats,
          [action.ticker]: [...(state.chats[action.ticker] || []), action.message],
        },
      };
    case 'reply':
      return {
        ...state,
        chats: {
          ...state.chats,
          [action.ticker]: (state.chats[action.ticker] || []).map((m) =>
            m.id === action.id ? { ...m, ...action.update } : m,
          ),
        },
      };
  }
}
const Store = createContext<{ state: WorkplaceState; dispatch: Dispatch<Action> } | null>(null);
export function WorkplaceProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(
    workplaceReducer,
    initialState,
    (initial): WorkplaceState => {
      try {
        return {
          ...initial,
          newsOpen: true,
          theme: localStorage.getItem('jev-workplace-theme') === 'dark' ? 'dark' : 'light',
          language: localStorage.getItem('jev-workplace-language') === 'zh' ? 'zh' : 'en',
        };
      } catch {
        return initial;
      }
    },
  );
  return <Store.Provider value={{ state, dispatch }}>{children}</Store.Provider>;
}
export function useWorkplace() {
  const value = useContext(Store);
  if (!value) throw new Error('WorkplaceProvider is required');
  return value;
}
