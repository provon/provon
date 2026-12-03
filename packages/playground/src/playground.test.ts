import { describe, expect, it } from 'vitest';
import {
  buildAgentModelRequestBody,
  defaultPlaygroundEnabledTools,
  DEFAULT_AGENT_EXECUTION_LIMITS,
  normalizeEnabledToolNames,
} from './playground.js';

describe('Agent Playground domain', () => {
  it('defaults to web search and bounded execution', () => {
    expect(defaultPlaygroundEnabledTools()).toEqual(['web_search']);
    expect(DEFAULT_AGENT_EXECUTION_LIMITS).toMatchObject({
      max_steps: 8,
      max_tool_calls: 12,
      timeout_ms: 120_000,
    });
  });

  it('normalizes enabled tool names into a de-duplicated string list', () => {
    expect(normalizeEnabledToolNames(['web_search', 'web_search', 3 as unknown, ''])).toEqual([
      'web_search',
    ]);
    expect(normalizeEnabledToolNames(undefined)).toEqual([]);
  });

  it('builds a tool-capable OpenAI chat request', () => {
    const body = buildAgentModelRequestBody(
      {
        system_prompt: 'Use sources.',
        messages: [{ role: 'user', content: 'Search this.' }],
        params: { temperature: 0.2 },
      },
      {
        tools: [
          {
            type: 'function',
            function: {
              name: 'web_search',
              description: 'Search the web.',
              parameters: { type: 'object' },
            },
          },
        ],
      },
    );
    expect(body.messages).toEqual([
      { role: 'system', content: 'Use sources.' },
      { role: 'user', content: 'Search this.' },
    ]);
    expect(body.tool_choice).toBe('auto');
    expect(body.tools).toHaveLength(1);
  });
});
