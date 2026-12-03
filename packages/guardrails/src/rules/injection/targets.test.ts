import { describe, expect, it } from 'vitest';
import { collectInjectionTargets } from './targets.js';
describe('collectInjectionTargets', () => {
  it('includes Responses string input and never treats an assistant message as a user turn', () => {
    expect(collectInjectionTargets({ input: 'ordinary prose' }, {})).toMatchObject([
      { scope: 'user_message', text: 'ordinary prose' },
    ]);
    expect(
      collectInjectionTargets(
        {
          input: [
            { type: 'message', role: 'user', content: 'question' },
            { type: 'message', role: 'assistant', content: 'answer' },
          ],
        },
        {},
      ),
    ).toMatchObject([{ scope: 'user_message', text: 'question' }]);
  });
  it('collects the latest user turn and decoded tool results for all three protocols', () => {
    const bodies = [
      {
        messages: [
          { role: 'user', content: 'first question' },
          { role: 'user', content: 'latest question' },
          { role: 'tool', tool_call_id: 'c', content: 'tool payload' },
        ],
      },
      {
        input: [
          { role: 'user', content: [{ type: 'input_text', text: 'responses question' }] },
          { type: 'function_call_output', call_id: 'c', output: 'responses payload' },
        ],
      },
      {
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'anthropic question' },
              { type: 'tool_result', tool_use_id: 'c', content: 'anthropic payload' },
            ],
          },
        ],
      },
    ];

    const targets = bodies.map((body) => collectInjectionTargets(body, undefined));
    expect(targets[0]!.map((target) => [target.scope, target.text])).toEqual([
      ['user_message', 'latest question'],
      ['tool_result', 'tool payload'],
    ]);
    expect(targets[1]!.map((target) => target.scope)).toEqual(['user_message', 'tool_result']);
    expect(targets[2]![0]).toMatchObject({ scope: 'user_message', text: 'anthropic question' });
    expect(targets[2]![1]).toMatchObject({ scope: 'tool_result', text: 'anthropic payload' });
    expect(targets[2]![1]!.location).not.toBeNull();
  });

  it('honors scope flags', () => {
    const body = {
      messages: [
        { role: 'user', content: 'question' },
        { role: 'tool', tool_call_id: 'c', content: 'payload' },
      ],
    };
    expect(collectInjectionTargets(body, { scanToolResults: false })).toHaveLength(1);
    expect(collectInjectionTargets(body, { scanUserMessages: false })).toEqual([
      expect.objectContaining({ scope: 'tool_result' }),
    ]);
  });

  it('bounds the number of targets, keeping the newest', () => {
    const body = {
      input: Array.from({ length: 20 }, (_, index) => ({
        type: 'function_call_output',
        call_id: `c${index}`,
        output: `payload ${index}`,
      })),
    };
    const targets = collectInjectionTargets(body, { maxTargets: 5 });
    expect(targets).toHaveLength(5);
    expect(targets[targets.length - 1]!.text).toBe('payload 19');
  });

  it('never throws on empty or malformed bodies', () => {
    expect(collectInjectionTargets(null, undefined)).toEqual([]);
    expect(collectInjectionTargets({ messages: 'nope' }, undefined)).toEqual([]);
  });
});
