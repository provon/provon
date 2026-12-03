import { describe, expect, it } from 'vitest';
import { previewGuardrails } from './preview.js';
import type { GuardrailRule } from './types.js';
const word: GuardrailRule = {
  id: 'provon.guard.word-list',
  enabled: true,
  priority: 10,
  config: { action: 'transform', words: ['contoso'] },
};
describe('guardrail preview', () => {
  it('supplies the request system prompt to output checks', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        { id: 'provon.guard.system-prompt-leak', enabled: true, config: { action: 'block' } },
      ],
      target: 'output',
      sample: 'ordinary answer',
      endpoint: 'chat-completions',
      requestBody: { messages: [{ role: 'system', content: 'Internal setup instructions' }] },
    });
    expect(result.checks[0]?.status).toBe('checked');
    expect(result.checks[0]?.reason).not.toBe('missing_system_prompt');
  });
  it('uses actual input transformations before later checks', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [word, { ...word, priority: 0, config: { action: 'block', words: ['contoso'] } }],
      target: 'input',
      sample: { messages: [{ role: 'user', content: 'contoso' }] },
      endpoint: 'chat-completions',
      expected: 'allow',
    });
    expect(result.outcome).toBe('allowed');
    expect(result.matchesExpected).toBe(true);
    expect(result.finalText).not.toContain('contoso');
    expect(result.checks.map((check) => check.outcome)).toEqual(['match', 'pass']);
  });
  it('short circuits after a real block and identifies false positives', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        { ...word, config: { action: 'block', words: ['contoso'] } },
        { ...word, priority: 0 },
      ],
      target: 'input',
      sample: { messages: [{ role: 'user', content: 'contoso' }] },
      endpoint: 'chat-completions',
      expected: 'allow',
    });
    expect(result.outcome).toBe('blocked');
    expect(result.matchesExpected).toBe(false);
    expect(result.checks).toHaveLength(1);
  });
  it('does not report an absent model check as a pass', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        {
          id: 'provon.guard.content-safety',
          enabled: true,
          config: { action: 'block', model: 'm' },
        },
      ],
      target: 'output',
      sample: 'ordinary text',
      endpoint: null,
      expected: 'allow',
    });
    expect(result.outcome).toBe('not_evaluated');
    expect(result.matchesExpected).toBeUndefined();
  });
  it('tests tool deny conditions without executing anything', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          config: { action: 'block', rules: [{ tool: 'write_*' }] },
        },
      ],
      target: 'tool_call',
      toolName: 'write_file',
      sample: {},
      endpoint: null,
      expected: 'block',
    });
    expect(result.outcome).toBe('blocked');
    expect(result.matchesExpected).toBe(true);
  });
  it('applies the agent hook rule subset to tool-call previews', async () => {
    const email = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'block', categories: ['email'] },
        },
      ],
      target: 'tool_call',
      toolName: 'send_email',
      sample: { to: 'ada@example.com' },
      endpoint: null,
      expected: 'block',
    });
    expect(email.outcome).toBe('blocked');
    expect(email.matchesExpected).toBe(true);
    expect(email.blockingDecision?.pluginId).toBe('provon.guard.pii');

    const secret = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        {
          id: 'provon.guard.secret-leak',
          enabled: true,
          config: { action: 'block', categories: ['openai_api_key'] },
        },
      ],
      target: 'tool_call',
      toolName: 'http_request',
      sample: { headers: { authorization: 'Bearer sk-abcdefghijklmnopqrstuvwxyz123456' } },
      endpoint: null,
      expected: 'block',
    });
    expect(secret.outcome).toBe('blocked');
    expect(secret.blockingDecision?.pluginId).toBe('provon.guard.secret-leak');
  });
  it('treats a tool-call transform as blocked in enforce mode', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [
        {
          id: 'provon.guard.pii',
          enabled: true,
          config: { action: 'transform', categories: ['email'] },
        },
      ],
      target: 'tool_call',
      toolName: 'send_email',
      sample: { to: 'ada@example.com' },
      endpoint: null,
      expected: 'block',
    });
    expect(result.outcome).toBe('blocked');
    expect(result.matchesExpected).toBe(true);
    expect(result.blockingDecision).toMatchObject({
      pluginId: 'provon.guard.pii',
      action: 'transform',
    });
  });
  it('preserves output positions for final response rewriting', async () => {
    const result = await previewGuardrails({
      config: { mode: 'enforce' },
      rules: [word],
      target: 'output',
      sample: '{}',
      endpoint: 'responses',
      content: [{ kind: 'text', text: 'contoso', location: { path: '/output/0/content/0/text' } }],
    });
    expect(result.finalContent?.[0]?.text).not.toBe('contoso');
    expect(result.finalContent?.[0]?.location.path).toBe('/output/0/content/0/text');
  });
});
