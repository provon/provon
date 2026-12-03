import { describe, expect, it } from 'vitest';
import { otlpAnyValueToAttributeValue, otlpKvsToAttributeRecord } from './attributes.js';

describe('OTLP attributes', () => {
  it('drops prototype-mutating top-level attribute keys', () => {
    const attributes = otlpKvsToAttributeRecord([
      {
        key: '__proto__',
        value: {
          kvlistValue: {
            values: [
              {
                key: 'gen_ai.conversation.id',
                value: { stringValue: 'forged-conversation' },
              },
            ],
          },
        },
      },
      { key: 'safe', value: { stringValue: 'value' } },
    ]);

    expect(attributes).toEqual({ safe: 'value' });
    expect(attributes['gen_ai.conversation.id']).toBeUndefined();
  });

  it('drops prototype-mutating keys from nested kvlists', () => {
    const converted = otlpAnyValueToAttributeValue({
      kvlistValue: {
        values: [
          { key: 'constructor', value: { stringValue: 'forged' } },
          { key: 'safe', value: { stringValue: 'value' } },
        ],
      },
    });

    expect(converted).toEqual({ ok: true, value: { safe: 'value' } });
  });
});
