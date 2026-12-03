import { describe, expect, it } from 'vitest';
import { matchRepeatedToolCall } from './check.js';
/** Four identical shell calls plus their results, expressed per protocol. */
function chatBody(result: string) {
  return {
    messages: [
      ...Array.from({ length: 4 }, () => ({
        role: 'assistant',
        tool_calls: [
          { id: 'c', type: 'function', function: { name: 'shell', arguments: '{"cmd":"ls"}' } },
        ],
      })),
      { role: 'tool', tool_call_id: 'c', name: 'shell', content: result },
    ],
  };
}

function responsesBody(result: string) {
  return {
    input: [
      ...Array.from({ length: 4 }, () => ({
        type: 'function_call',
        call_id: 'c',
        name: 'shell',
        arguments: '{"cmd":"ls"}',
      })),
      { type: 'function_call_output', call_id: 'c', output: result },
    ],
  };
}

function messagesBody(result: string) {
  return {
    messages: [
      {
        role: 'assistant',
        content: Array.from({ length: 4 }, () => ({
          type: 'tool_use',
          id: 'c',
          name: 'shell',
          input: { cmd: 'ls' },
        })),
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'c', content: result }],
      },
    ],
  };
}

const bodies = () =>
  [
    ['chat-completions', chatBody('done')],
    ['responses', responsesBody('done')],
    ['messages', messagesBody('done')],
  ] as const;

describe('repeated tool calls across protocols', () => {
  for (const [label, body] of bodies()) {
    it(`flags duplicate calls on ${label}`, async () => {
      const match = await matchRepeatedToolCall(body, { maxRepeats: 3 });
      expect(match?.metric).toBe('repeat_count');
      expect(match?.value).toBe(4);
      expect(match?.evidence?.['gen_ai.tool.name']).toBe('shell');
    });
  }

  it('does not flag distinct arguments', async () => {
    const body = {
      messages: [
        {
          role: 'assistant',
          tool_calls: [
            { function: { name: 'shell', arguments: '{"cmd":"ls"}' } },
            { function: { name: 'shell', arguments: '{"cmd":"pwd"}' } },
          ],
        },
      ],
    };
    expect(await matchRepeatedToolCall(body, { maxRepeats: 1 })).toBeNull();
  });
});
