import { describe, expect, it } from 'vitest';
import { matchToolErrorLoop } from './check.js';
describe('tool error loops across protocols', () => {
  const errorBodies = [
    [
      'chat-completions',
      {
        messages: Array.from({ length: 4 }, () => ({
          role: 'tool',
          tool_call_id: 'c',
          name: 'shell',
          content: 'Error: Unauthorized token expired',
        })),
      },
    ],
    [
      'responses',
      {
        input: Array.from({ length: 4 }, () => ({
          type: 'function_call_output',
          call_id: 'c',
          output: 'Error: timeout while contacting service',
        })),
      },
    ],
    [
      'messages',
      {
        messages: [
          {
            role: 'user',
            content: Array.from({ length: 4 }, () => ({
              type: 'tool_result',
              tool_use_id: 'c',
              content: 'Exception: failed',
            })),
          },
        ],
      },
    ],
  ] as const;

  for (const [label, body] of errorBodies) {
    it(`flags repeated error results on ${label}`, async () => {
      expect((await matchToolErrorLoop(body, { maxRepeats: 3 }))?.metric).toBe(
        'error_repeat_count',
      );
    });
  }

  it('ignores successful results that merely mention the word error', async () => {
    const body = {
      messages: [
        { role: 'user', content: 'go' },
        {
          role: 'assistant',
          content: Array.from({ length: 4 }, () => ({
            type: 'tool_use',
            id: 'c',
            name: 'lookup',
            input: {},
          })),
        },
        {
          role: 'user',
          content: Array.from({ length: 4 }, () => ({
            type: 'tool_result',
            tool_use_id: 'c',
            content: '{"error": null, "ok": true}',
          })),
        },
      ],
    };
    expect(await matchToolErrorLoop(body, { maxRepeats: 3 })).toBeNull();
  });
});
