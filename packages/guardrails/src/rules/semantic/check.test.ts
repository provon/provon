import { describe, expect, it, vi } from 'vitest';
import { prepareChecks } from './check.js';
import type { GuardrailSample } from '../../check-types.js';
const policy = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  action: 'block',
  model: id,
  policy: 'respect the policy',
  ...extra,
});
describe('semantic input review', () => {
  it('owns direction/action grouping and explicit misconfiguration decisions', () => {
    const checks = prepareChecks({
      posture: 'enforce',
      direction: 'input',
      rule: {
        id: 'provon.guard.semantic',
        enabled: true,
        config: {
          policies: [
            policy('block'),
            policy('audit', { action: 'audit' }),
            policy('output', { directions: ['output'] }),
          ],
        },
      },
    });
    expect(checks.map((check) => [check.policyId, check.audit])).toEqual([
      ['block', false],
      ['audit', true],
    ]);
  });
  it('routes a policy without a model through Auto Router', async () => {
    const checks = prepareChecks({
      posture: 'enforce',
      direction: 'input',
      rule: {
        id: 'provon.guard.semantic',
        enabled: true,
        config: {
          policies: [policy('auto-policy', { model: '' })],
          caching: false,
        },
      },
    });
    const invokeModel = vi.fn(async () => '{"verdict":"allow"}');
    for (const check of checks) {
      await check.check(
        {
          direction: 'input',
          body: { messages: [{ role: 'user', content: 'hello' }] },
          bodyText: 'hello',
          endpoint: 'chat-completions',
        },
        { invokeModel, resolveContextWindow: async () => null, now: Date.now },
      );
    }
    expect(invokeModel).toHaveBeenCalledWith(expect.objectContaining({ model: 'auto' }));
  });
  it('retains fail-open evidence before a later policy blocks', async () => {
    const checks = prepareChecks({
      posture: 'enforce',
      direction: 'input',
      rule: {
        id: 'provon.guard.semantic',
        enabled: true,
        config: {
          policies: [policy('open', { onCheckerError: 'open' }), policy('block')],
          caching: false,
        },
      },
    });
    const invokeModel = vi.fn(async (request) => {
      if (request.model === 'open') throw new Error('unavailable');
      return '{"verdict":"block"}';
    });
    const decisions = [];
    for (const check of checks) {
      const result = await check.check(
        {
          direction: 'input',
          body: { messages: [{ role: 'user', content: 'hello' }] },
          bodyText: 'hello',
          endpoint: 'chat-completions',
        },
        { invokeModel, resolveContextWindow: async () => null, now: Date.now },
      );
      if (result.status === 'checked') decisions.push(...result.decisions);
      if (decisions.some((decision) => decision.action === 'block')) break;
    }
    expect(decisions.map((d) => d.action)).toEqual(['audit', 'block']);
    expect(decisions.find((decision) => decision.action === 'block')?.category).toBe('block');
  });
});

const toolSample = (toolName: string): GuardrailSample => ({
  direction: 'output',
  endpoint: null,
  candidate: '{"cmd":"ls"}',
  requestBody: null,
  bufferedStream: false,
  content: [{ kind: 'tool_arguments', text: '{"cmd":"ls"}', location: { path: '' }, toolName }],
});

const textSample: GuardrailSample = {
  direction: 'input',
  body: { messages: [{ role: 'user', content: 'hello' }] },
  bodyText: 'hello',
  endpoint: 'chat-completions',
};

const modelServices = () => ({
  invokeModel: vi.fn(async () => '{"verdict":"block"}'),
  resolveContextWindow: async () => null,
  now: Date.now,
});

describe('semantic tool patterns', () => {
  const checksFor = (toolPatterns: string[]) =>
    prepareChecks({
      posture: 'enforce',
      direction: 'output',
      rule: {
        id: 'provon.guard.semantic',
        enabled: true,
        config: { policies: [policy('scoped', { toolPatterns })], caching: false },
      },
    });

  it('checks only tool calls matching a configured pattern', async () => {
    const [check] = checksFor(['bash']);
    const matching = modelServices();
    const matched = await check!.check(toolSample('Bash'), matching);
    expect(matched.status).toBe('checked');
    if (matched.status === 'checked') expect(matched.decisions).toHaveLength(1);
    expect(matching.invokeModel).toHaveBeenCalledTimes(1);

    const unmatchedServices = modelServices();
    const unmatched = await check!.check(toolSample('Read'), unmatchedServices);
    expect(unmatched).toEqual({ status: 'checked', decisions: [] });
    expect(unmatchedServices.invokeModel).not.toHaveBeenCalled();
  });

  it('checks every tool call when patterns are empty', async () => {
    const [check] = checksFor([]);
    const bash = modelServices();
    const bashResult = await check!.check(toolSample('Bash'), bash);
    const read = modelServices();
    const readResult = await check!.check(toolSample('Read'), read);
    expect(bashResult.status).toBe('checked');
    expect(readResult.status).toBe('checked');
    if (bashResult.status === 'checked') expect(bashResult.decisions).toHaveLength(1);
    if (readResult.status === 'checked') expect(readResult.decisions).toHaveLength(1);
    expect(bash.invokeModel).toHaveBeenCalledTimes(1);
    expect(read.invokeModel).toHaveBeenCalledTimes(1);
  });

  it('does not filter Gateway responses by tool pattern', async () => {
    const [check] = checksFor(['Bash']);
    const services = modelServices();
    const gatewayOutput: GuardrailSample = {
      direction: 'output',
      endpoint: 'chat-completions',
      candidate: '{"cmd":"ls"}',
      requestBody: null,
      bufferedStream: false,
      content: [
        { kind: 'tool_arguments', text: '{"cmd":"ls"}', location: { path: '' }, toolName: 'Read' },
      ],
    };
    const result = await check!.check(gatewayOutput, services);
    expect(result.status).toBe('checked');
    if (result.status === 'checked') expect(result.decisions).toHaveLength(1);
    expect(services.invokeModel).toHaveBeenCalledTimes(1);
  });

  it('leaves input text samples unfiltered', async () => {
    const [check] = prepareChecks({
      posture: 'enforce',
      direction: 'input',
      rule: {
        id: 'provon.guard.semantic',
        enabled: true,
        config: { policies: [policy('scoped', { toolPatterns: ['Bash'] })], caching: false },
      },
    });
    const services = modelServices();
    const result = await check!.check(textSample, services);
    expect(result.status).toBe('checked');
    if (result.status === 'checked') expect(result.decisions).toHaveLength(1);
    expect(services.invokeModel).toHaveBeenCalledTimes(1);
  });
});
