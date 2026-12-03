import { describe, expect, it } from 'vitest';
import { matchRepeatedToolResult } from './check.js';
describe('repeated tool results across protocols', () => {
  function repeatedBodies() {
    return [
      [
        'chat-completions',
        {
          messages: Array.from({ length: 4 }, () => ({
            role: 'tool',
            tool_call_id: 'c',
            name: 'poll',
            content: 'pending',
          })),
        },
      ],
      [
        'responses',
        {
          input: Array.from({ length: 4 }, () => ({
            type: 'function_call_output',
            call_id: 'c',
            output: 'pending',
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
                content: 'pending',
              })),
            },
          ],
        },
      ],
    ] as const;
  }

  for (const [label, body] of repeatedBodies()) {
    it(`flags identical consecutive results on ${label}`, async () => {
      const match = await matchRepeatedToolResult(body, { maxRepeats: 3 });
      expect(match?.metric).toBe('repeat_count');
      expect(match?.value).toBe(4);
    });
  }
});
