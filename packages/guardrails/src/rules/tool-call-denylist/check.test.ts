import { describe, expect, it } from 'vitest';
import { getPath } from './conditions.js';
import { wildcardMatch } from '../../wildcard-match.js';
import { matchDeniedToolCall, matchToolCallDenylist } from './check.js';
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

describe('tool-call-denylist rules across protocols', () => {
  it('matches literal wildcard patterns without regex semantics', () => {
    expect(wildcardMatch(' FILES_*_READ ', 'files_project_read')).toBe(true);
    expect(wildcardMatch('a***b*c', 'aZZbQc')).toBe(true);
    expect(wildcardMatch('read.v1', 'readXv1')).toBe(false);
    expect(wildcardMatch('a*b', 'abx')).toBe(false);
    expect(wildcardMatch('*', '')).toBe(true);
    expect(wildcardMatch('a*'.repeat(128) + 'b', 'a'.repeat(256))).toBe(false);
  });
  it('never reads inherited argument fields', () => {
    expect(getPath(Object.create({ project: 'restricted' }), 'project')).toBeUndefined();
    expect(getPath({ projects: [{ id: 'p' }] }, 'projects.0.id')).toBe('p');
  });
  const params = {
    rules: [
      { id: 'no-shell', tool: 'shell', op: 'exists', category: 'dangerous' },
      { id: 'amount', tool: 'transfer', field: 'amount', op: 'gt', value: 1000, category: 'limit' },
    ],
  };

  for (const [label, body] of bodies()) {
    it(`matches a shell call on ${label}`, async () => {
      const match = await matchToolCallDenylist(body, params);
      expect(match?.category).toBe('dangerous');
      expect(match?.evidence?.['gen_ai.tool.name']).toBe('shell');
    });
  }

  it('evaluates a numeric argument rule for Anthropic object input', async () => {
    const body = {
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't', name: 'transfer', input: { amount: 5000 } }],
        },
      ],
    };
    const match = await matchToolCallDenylist(body, params);
    expect(match?.category).toBe('limit');
  });

  it('evaluates a numeric argument rule for Responses string arguments', async () => {
    const body = {
      input: [{ type: 'function_call', name: 'transfer', arguments: '{"amount":20}' }],
    };
    expect(await matchToolCallDenylist(body, params)).toBeNull();
  });

  it('matches text operators when the arguments never decoded to an object', async () => {
    const raw = '{"tool_input":"rm -rf /tmp/x"}';
    const match = await matchDeniedToolCall('Bash', raw, [
      {
        id: 'no-rm',
        toolPattern: '*',
        argumentPath: 'command',
        operator: 'contains',
        expectedValue: 'rm -rf',
        reason: null,
        category: 'destructive',
      },
    ]);
    expect(match?.category).toBe('destructive');

    const undecodable = {
      messages: [
        {
          role: 'assistant',
          tool_calls: [
            { type: 'function', function: { name: 'Bash', arguments: 'rm -rf /tmp/x' } },
          ],
        },
      ],
    };
    const viaBody = await matchToolCallDenylist(undecodable, {
      rules: [{ tool: 'Bash', field: 'command', op: 'contains', value: 'rm -rf' }],
    });
    expect(viaBody?.category).toBe('tool_call_denylist');
  });

  it('carries an administrator-configured reason as evidence', async () => {
    const match = await matchToolCallDenylist(chatBody('done'), {
      rules: [
        {
          id: 'no-shell',
          tool: 'shell',
          op: 'exists',
          reason: 'Shell access requires human approval.',
        },
      ],
    });
    expect(match?.evidence?.['provon.guard.reason']).toBe('Shell access requires human approval.');
    const withoutReason = await matchToolCallDenylist(chatBody('done'), params);
    expect(withoutReason?.evidence?.['provon.guard.reason']).toBeUndefined();
  });
});
