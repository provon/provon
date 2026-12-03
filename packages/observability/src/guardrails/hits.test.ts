import { describe, expect, it } from 'vitest';
import {
  guardrailHitsFromEvents,
  guardrailHitsFromSpans,
  isGuardrailPluginId,
  mergeGuardrailHits,
  readGuardrailHits,
} from './hits.js';
const event = (pluginId: string, name = 'provon.guard.match') => ({
  name,
  time_ms: 100,
  attributes: { 'provon.guard.plugin.id': pluginId },
});
describe('guardrail hits', () => {
  it('counts events, not evidence counts, actions, keywords or attributes', () => {
    expect(
      guardrailHitsFromSpans([
        {
          events: [
            event('provon.guard.pii'),
            event('provon.guard.pii'),
            event('provon.guard.old-rule'),
            event('provon.guard.pii', 'other'),
          ],
        },
      ]),
    ).toEqual({ 'provon.guard.pii': 2, 'provon.guard.old-rule': 1 });
    expect(guardrailHitsFromEvents([])).toEqual({});
    expect(
      guardrailHitsFromEvents([
        {
          ...event('provon.guard.pii'),
          attributes: {
            'provon.guard.plugin.id': 'provon.guard.pii',
            'provon.guard.match.count': 20,
            'provon.guard.action': 'audit',
          },
        },
      ]),
    ).toEqual({ 'provon.guard.pii': 1 });
  });
  it('validates persisted keys and counts', () => {
    expect(isGuardrailPluginId("provon.guard.x' OR TRUE")).toBe(false);
    expect(readGuardrailHits('{"provon.guard.pii":2}')).toEqual({ 'provon.guard.pii': 2 });
    expect(() => readGuardrailHits('{"__proto__":1}')).toThrow();
    expect(() => readGuardrailHits('{"provon.guard.pii":-1}')).toThrow();
  });
  it('merges summaries and rejects overflowing counts', () => {
    expect(
      mergeGuardrailHits([
        { 'provon.guard.pii': 2 },
        { 'provon.guard.pii': 3, 'provon.guard.old-rule': 1 },
      ]),
    ).toEqual({ 'provon.guard.pii': 5, 'provon.guard.old-rule': 1 });
    expect(() =>
      mergeGuardrailHits([
        { 'provon.guard.pii': Number.MAX_SAFE_INTEGER },
        { 'provon.guard.pii': 1 },
      ]),
    ).toThrow();
  });
});
