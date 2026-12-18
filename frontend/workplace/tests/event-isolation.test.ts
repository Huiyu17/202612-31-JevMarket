import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHistory } from '../src/context';
import type { ChatMessage } from '../src/types';

test('history is isolated by event and ticker, dropping legacy records', () => {
  const messages = [
    {
      id: 'a',
      role: 'assistant',
      text: 'Event A answer',
      status: 'ready',
      event_id: 'A',
      ticker: 'AAA',
    },
    {
      id: 'b',
      role: 'user',
      text: 'Event B question',
      status: 'ready',
      event_id: 'B',
      ticker: 'AAA',
    },
    {
      id: 'c',
      role: 'assistant',
      text: 'Other ticker',
      status: 'ready',
      event_id: 'B',
      ticker: 'BBB',
    },
    { id: 'd', role: 'assistant', text: 'Legacy answer', status: 'ready' },
  ] as ChatMessage[];
  const result = buildHistory(messages, 'B', 'AAA');
  assert.deepEqual(
    result.map((t) => t.text),
    ['Event B question'],
  );
});
