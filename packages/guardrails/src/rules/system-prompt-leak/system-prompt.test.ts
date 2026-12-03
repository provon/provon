import { describe, expect, it } from 'vitest';
import { extractSystemPromptText } from './system-prompt.js';
describe('extractSystemPromptText', () => {
  it('reads string and structured system content from messages and input arrays', () => {
    expect(
      extractSystemPromptText({ messages: [{ role: 'system', content: 'hidden rule' }] }),
    ).toBe('hidden rule');
    expect(
      extractSystemPromptText({
        input: [
          {
            role: 'system',
            content: [{ type: 'text', text: 'structured rule' }],
          },
        ],
      }),
    ).toBe('structured rule');
  });

  it('returns null without a usable system prompt', () => {
    expect(extractSystemPromptText({ messages: [{ role: 'user', content: 'hi' }] })).toBeNull();
    expect(extractSystemPromptText(null)).toBeNull();
    // Too short to evaluate reliably.
    expect(
      extractSystemPromptText({ messages: [{ role: 'system', content: 'short' }] }),
    ).toBeNull();
  });
});
