import { describe, expect, it } from 'vitest';
import {
  createGatewayAnthropicToolUseId,
  createGatewayChatCompletionId,
  createGatewayFunctionCallItemId,
  createGatewayResponseMessageItemId,
  createGatewayResponsesId,
  createGatewayResponsesMessageId,
  createGatewayToolCallId,
} from './object-ids.js';

/** Fixed 48-bit millisecond timestamp used for deterministic golden vectors. */
const FIXED_NOW_MS = 1767225600000;
const ZERO_RANDOM_SEED = Array.from({ length: 16 }, () => 0);
const MIXED_RANDOM_SEED = [
  0xa5, 0x7c, 0x1f, 0xe3, 0x09, 0x6b, 0x4d, 0x2e, 0x91, 0xb8, 0x37, 0xc0, 0x5a, 0xf2, 0x84, 0x1d,
];

function deterministicOptions(seed: number[]) {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(seed) };
}

describe('protocol object generated ids', () => {
  it.each([
    ['createGatewayResponsesId', createGatewayResponsesId, 'gwrp'],
    ['createGatewayResponsesMessageId', createGatewayResponsesMessageId, 'gwms'],
    ['createGatewayResponseMessageItemId', createGatewayResponseMessageItemId, 'gwms'],
    ['createGatewayToolCallId', createGatewayToolCallId, 'gwtc'],
    ['createGatewayFunctionCallItemId', createGatewayFunctionCallItemId, 'gwfc'],
    ['createGatewayChatCompletionId', createGatewayChatCompletionId, 'gwcc'],
    ['createGatewayAnthropicToolUseId', createGatewayAnthropicToolUseId, 'gwtu'],
  ])(
    '%s uses a fixed four-letter prefix followed by a 32-character hex body',
    (_n, factory, prefix) => {
      const id = factory();
      expect(id.startsWith(prefix)).toBe(true);
      expect(id.slice(4)).toMatch(/^[0-9a-f]{32}$/);
    },
  );

  it('every factory output carries the v7 version and variant markers', () => {
    const factories = [
      createGatewayResponsesId,
      createGatewayResponsesMessageId,
      createGatewayResponseMessageItemId,
      createGatewayToolCallId,
      createGatewayFunctionCallItemId,
      createGatewayChatCompletionId,
      createGatewayAnthropicToolUseId,
    ];
    for (const factory of factories) {
      const hex = factory().slice(4);
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('is unique within the same millisecond window and ordered by creation time', async () => {
    const first = createGatewayChatCompletionId();
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = createGatewayChatCompletionId();
    expect(first < second).toBe(true);

    const ids = new Set<string>();
    for (let index = 0; index < 20_000; index += 1) ids.add(createGatewayToolCallId());
    expect(ids.size).toBe(20_000);
  });
});

describe('protocol object ids fixed-timestamp golden bytes', () => {
  it.each([
    ['createGatewayResponsesId', createGatewayResponsesId, 'gwrp'],
    ['createGatewayResponsesMessageId', createGatewayResponsesMessageId, 'gwms'],
    ['createGatewayResponseMessageItemId', createGatewayResponseMessageItemId, 'gwms'],
    ['createGatewayToolCallId', createGatewayToolCallId, 'gwtc'],
    ['createGatewayFunctionCallItemId', createGatewayFunctionCallItemId, 'gwfc'],
    ['createGatewayChatCompletionId', createGatewayChatCompletionId, 'gwcc'],
    ['createGatewayAnthropicToolUseId', createGatewayAnthropicToolUseId, 'gwtu'],
  ])('%s emits the exact zero-random body under a fixed clock', (_n, factory, prefix) => {
    expect(factory(deterministicOptions(ZERO_RANDOM_SEED))).toBe(
      `${prefix}019b76daa80070008000000000000000`,
    );
  });

  it('createGatewayResponsesId emits the exact mixed-random body under a fixed clock', () => {
    expect(createGatewayResponsesId(deterministicOptions(MIXED_RANDOM_SEED))).toBe(
      'gwrp019b76daa80074d2ba46e3c05af2841d',
    );
  });
});
