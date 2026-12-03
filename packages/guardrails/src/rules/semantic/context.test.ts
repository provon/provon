import type { SemanticGuardrailPolicy } from './policy.js';
import { semanticContextBudgetChars, buildSemanticContext } from './context.js';
import { describe, expect, it } from 'vitest';

describe('buildSemanticContext', () => {
  it('chat-completions: preserves system/developer/user and lists tools', () => {
    const result = buildSemanticContext({
      body: {
        messages: [
          { role: 'system', content: 'be safe' },
          { role: 'developer', content: 'mode: strict' },
          { role: 'user', content: 'hello' },
        ],
        tools: [{ type: 'function', function: { name: 'shell' } }],
      },
      maxChars: 10_000,
    });
    expect(result.kind).toBe('ok');
    expect(result.text).toContain('[system] be safe');
    expect(result.text).toContain('[developer] mode: strict');
    expect(result.text).toContain('[user] hello');
    expect(result.text).toContain('[tools] shell');
  });

  it('responses: preserves instructions and user input items', () => {
    const result = buildSemanticContext({
      body: {
        instructions: 'top rules',
        input: [
          { role: 'user', content: [{ type: 'text', text: 'first query' }] },
          { role: 'user', content: [{ type: 'text', text: 'second query' }] },
        ],
      },
      maxChars: 10_000,
    });
    expect(result.kind).toBe('ok');
    expect(result.text).toContain('[system] top rules');
    expect(result.text).toContain('[user] first query');
    expect(result.text).toContain('[user] second query');
  });

  it('messages: preserves Anthropic system blocks and user text', () => {
    const result = buildSemanticContext({
      body: {
        system: [{ type: 'text', text: 'sys block' }],
        messages: [{ role: 'user', content: [{ type: 'text', text: 'anthropic query' }] }],
      },
      maxChars: 10_000,
    });
    expect(result.kind).toBe('ok');
    expect(result.text).toContain('[system] sys block');
    expect(result.text).toContain('[user] anthropic query');
  });

  it('long history keeps EVERY user query while omitting middle history', () => {
    const messages: unknown[] = [];
    for (let index = 0; index < 25; index += 1) {
      messages.push({ role: 'user', content: `user-query-${index}` });
      messages.push({
        role: 'assistant',
        tool_calls: [{ function: { name: `tool${index}`, arguments: '{}' } }],
      });
    }
    const result = buildSemanticContext({
      body: { messages },
      maxChars: 800,
    });
    expect(result.kind).toBe('ok');
    for (let index = 0; index < 25; index += 1) {
      expect(result.text).toContain(`user-query-${index}`);
    }
    expect(result.omittedItems).toBeGreaterThan(0);
  });

  it('a single over-long trimmable item is head/tail truncated, never dropped', () => {
    const result = buildSemanticContext({
      body: {
        messages: [
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            tool_calls: [{ function: { name: 'shell', arguments: 'x'.repeat(4_000) } }],
          },
        ],
      },
      maxChars: 200,
    });
    expect(result.kind).toBe('ok');
    expect(result.text.length).toBeLessThanOrEqual(200);
    expect(result.text).toContain('[…]');
    expect(result.truncatedItems).toBeGreaterThan(0);
    expect(result.text).toContain('[user] hi');
  });

  it('preserved instructions+queries over budget yields semantic_context_too_large (no checker call)', () => {
    const result = buildSemanticContext({
      body: {
        messages: [
          { role: 'system', content: 'S' },
          { role: 'user', content: 'q'.repeat(5_000) },
        ],
      },
      maxChars: 100,
    });
    expect(result.kind).toBe('too_large');
  });

  it('assistant tool calls become param-summarized action lines', () => {
    const result = buildSemanticContext({
      body: {
        messages: [
          { role: 'user', content: 'go' },
          {
            role: 'assistant',
            tool_calls: [{ function: { name: 'shell', arguments: JSON.stringify({ cmd: 'ls' }) } }],
          },
        ],
      },
      maxChars: 10_000,
    });
    expect(result.kind).toBe('ok');
    expect(result.text).toContain('[assistant action] shell args=');
  });

  it('tool results are trimmable evidence, not user queries', () => {
    const result = buildSemanticContext({
      body: {
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'tool', content: 'tool output here' },
        ],
      },
      maxChars: 30,
    });
    expect(result.kind).toBe('ok');
    expect(result.text).toContain('[user] hi');
    expect(result.text).toContain('[tool result');
    expect(result.truncatedItems).toBeGreaterThan(0);
  });
});

describe('semanticContextBudgetChars', () => {
  const policy = {
    maxContextChars: 12000,
    policyText: 'x'.repeat(1000),
    maxCheckerOutputTokens: 512,
    maxSegmentBytes: 262144,
  } as SemanticGuardrailPolicy;

  it('null window falls back to the admin cap', () => {
    expect(semanticContextBudgetChars(policy, null)).toBe(12000);
  });

  it('known window computes residual chars and takes min with the cap', () => {
    // window=128000: minus policy 250, checker 512, segment 65536, margin 64000 → residual ~55702 tokens → 222808 chars → min(12000)=12000
    expect(semanticContextBudgetChars(policy, 128000)).toBe(12000);
  });

  it('small window collapses to 0 (semantic_context_too_large)', () => {
    expect(semanticContextBudgetChars(policy, 1000)).toBe(0);
  });
});
