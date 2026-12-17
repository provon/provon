import { describe, expect, it, vi } from 'vitest';
import { createProjectToolChecks } from './project-tool-checks.js';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import type { GuardrailRule } from '@provon/guardrails/types';
const caller = {
  organizationId: 'o',
  projectId: 'p',
  principal: { kind: 'api_key' as const, ref: 'key' },
};
const tool = { normalizedToolName: 'lookup', title: 'lookup', description: '', inputSchema: {} };
const policy = (posture: 'off' | 'enforce', rules: GuardrailRule[]) => ({
  config: {},
  posture,
  rules,
});
describe('project tool checks', () => {
  it('withholds unsafe/uninspectable results without exposing exception content', async () => {
    const checks = createProjectToolChecks({
      caller,
      payloadChecks: createMcpGuardrail(),
      settings: {
        get: async () => {
          throw new Error('secret source');
        },
      },
    });
    expect(await checks.scanInput(tool, {})).toEqual({
      allowed: false,
      reason: 'Tool call protection could not be evaluated.',
    });
    expect(await checks.scanOutput({ content: 'normal', isError: false }, tool)).toEqual({
      allowed: false,
      reason: 'Tool result protection could not be evaluated.',
    });
  });
  it('emits bounded audit events rather than inspected text', async () => {
    const checks = createProjectToolChecks({
      caller,
      payloadChecks: createMcpGuardrail(),
      settings: {
        get: async () =>
          policy('enforce', [
            {
              id: 'provon.guard.tool-call-denylist',
              enabled: true,
              config: { action: 'audit', rules: [{ tool: 'lookup' }] },
            },
          ]),
      },
    });
    const result = await checks.scanInput(tool, { field: 'private-content' });
    expect(result.allowed).toBe(true);
    expect(result.events?.map((event) => event.name)).toEqual([
      'provon.guard.check',
      'provon.guard.match',
    ]);
    expect(JSON.stringify(result.events)).not.toContain('private-content');
  });
  it('loads config only after payload checks and once per request scope', async () => {
    const get = vi.fn(async () => policy('off', []));
    const checks = createProjectToolChecks({
      caller,
      settings: { get },
      payloadChecks: createMcpGuardrail(),
    });
    expect(get).not.toHaveBeenCalled();
    expect((await checks.scanInput(tool, { authorization: 'no' })).allowed).toBe(false);
    expect(get).not.toHaveBeenCalled();
    await checks.scanInput(tool, {});
    await checks.scanOutput({ content: 'normal', isError: false }, tool);
    expect(get).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledWith({ projectId: 'p' });
  });
  it('applies configured deny conditions after existing payload checks', async () => {
    const get = async () =>
      policy('enforce', [
        {
          id: 'provon.guard.tool-call-denylist',
          enabled: true,
          config: {
            action: 'block',
            rules: [{ tool: 'lookup', field: 'project', op: 'eq', value: 'restricted' }],
          },
        },
      ]);
    const checks = createProjectToolChecks({
      caller,
      settings: { get },
      payloadChecks: createMcpGuardrail(),
    });
    expect((await checks.scanInput(tool, { project: 'restricted' })).allowed).toBe(false);
    expect((await checks.scanInput(tool, { project: 'ordinary' })).allowed).toBe(true);
  });
  it('reviews returned structured content with the trusted project context', async () => {
    const chat = vi.fn(async () => ({
      content: '{"verdict":"block","category":"indirect_injection"}',
      modelName: 'm',
      requestId: 'r',
      raw: '',
    }));
    const get = async () =>
      policy('enforce', [
        { id: 'provon.guard.injection', enabled: true, config: { action: 'block', model: 'm' } },
      ]);
    const checks = createProjectToolChecks({
      caller,
      settings: { get },
      payloadChecks: createMcpGuardrail(),
      modelClient: { chat, decide: chat, resolveDefaultDecisionModel: async () => null },
    });
    const result = await checks.scanOutput(
      { content: 'text', structuredContent: { text: 'ordinary' }, isError: false },
      tool,
    );
    expect(result.allowed).toBe(false);
    expect(chat).toHaveBeenCalledWith(
      expect.objectContaining({
        requestContext: { organizationId: 'o', projectId: 'p', actor: { type: 'system' } },
      }),
    );
  });
  it('audit-action rules do not withhold output and disabled protection does not call the reviewer', async () => {
    const chat = vi.fn(async () => ({
      content: '{"verdict":"block"}',
      modelName: 'm',
      requestId: 'r',
      raw: '',
    }));
    const modelClient = { chat, decide: chat, resolveDefaultDecisionModel: async () => null };
    const auditChecks = createProjectToolChecks({
      caller,
      settings: {
        get: async () =>
          policy('enforce', [
            {
              id: 'provon.guard.injection',
              enabled: true,
              config: { action: 'audit', model: 'm' },
            },
          ]),
      },
      payloadChecks: createMcpGuardrail(),
      modelClient,
    });
    expect(
      (await auditChecks.scanOutput({ content: 'ordinary', isError: false }, tool)).allowed,
    ).toBe(true);
    const disabledChecks = createProjectToolChecks({
      caller,
      settings: {
        get: async () =>
          policy('off', [
            {
              id: 'provon.guard.injection',
              enabled: false,
              config: { action: 'block', model: 'm' },
            },
          ]),
      },
      payloadChecks: createMcpGuardrail(),
      modelClient,
    });
    expect(
      (await disabledChecks.scanOutput({ content: 'ordinary', isError: false }, tool)).allowed,
    ).toBe(true);
    expect(chat).toHaveBeenCalledOnce();
  });
});
