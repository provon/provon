import { describe, expect, it } from 'vitest';
import { readSpanEvents, readTraceEvents } from './events.js';
const event = { name: 'custom.event', time_ms: 123, attributes: { value: '事实' } };
const multilingualEvent = {
  name: 'custom.event.i18n',
  time_ms: 124,
  attributes: {
    greeting: 'こんにちは',
    reply: '안녕하세요',
    note: 'مرحبا',
    accented: 'cafétéria ñ',
  },
};
describe('persisted events', () => {
  it('round-trips all event types and duplicate occurrences in order', () => {
    expect(readSpanEvents(JSON.stringify([event, event]))).toEqual([event, event]);
    expect(readTraceEvents(['[]', JSON.stringify([event])], 2)).toEqual([event]);
  });
  it('round-trips multilingual attribute payloads (kana, Hangul, Arabic, accented Latin)', () => {
    expect(readSpanEvents(JSON.stringify([event, multilingualEvent]))).toEqual([
      event,
      multilingualEvent,
    ]);
    expect(readTraceEvents(['[]', JSON.stringify([multilingualEvent])], 2)).toEqual([
      multilingualEvent,
    ]);
  });
  it('does not turn missing or malformed evidence into an empty list', () => {
    expect(() => readSpanEvents(null)).toThrow();
    expect(() => readSpanEvents('{}')).toThrow();
    expect(() => readSpanEvents('[{"name":"broken"}]')).toThrow();
    expect(() => readTraceEvents(['[]'], 2)).toThrow();
    expect(() => readTraceEvents([null], 1)).toThrow();
  });
  it('fails explicitly when event or span budgets are exceeded', () => {
    expect(() => readSpanEvents(Array.from({ length: 10_001 }, () => event))).toThrow(
      'event budget',
    );
    expect(() => readTraceEvents([], 10_001)).toThrow('span budget');
  });
});
