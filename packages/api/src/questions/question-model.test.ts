import { describe, expect, it, vi } from 'vitest';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import type { GatewayModelClient } from '../host-adapters/gateway-model-client.js';
import { GatewayQuestionModel } from './question-model.js';

const PROMPT = {
  items: [
    {
      text: 'Which package manager does this project use?',
      options: [{ label: 'pnpm' }, { label: 'npm' }],
      multi_select: false,
    },
  ],
};

function client(overrides: Partial<GatewayModelClient> = {}): GatewayModelClient {
  return {
    chat: vi.fn(async () => ({
      content: '{"answerable":true}',
      modelName: 'auto-routed',
      requestId: 'r',
      raw: '',
    })),
    decide: vi.fn(async () => ({
      content: '{"answerable":true}',
      modelName: 'auto-routed',
      requestId: 'r',
      raw: '',
    })),
    ...overrides,
  };
}

function model(modelClient: GatewayModelClient): GatewayQuestionModel {
  return new GatewayQuestionModel({
    modelClient,
    projectOrganizations: { resolveOrganizationId: async () => 'org_1' },
  });
}

describe('GatewayQuestionModel', () => {
  it('answers through Auto Router on chat completions', async () => {
    const modelClient = client();
    const content = await model(modelClient).propose({
      projectId: 'project_1',
      prompt: PROMPT,
      context: 'Setting up CI.',
      evidence: [{ kind: 'memory', ref: 'm1', excerpt: 'Use pnpm.', label: 'convention' }],
    });

    expect(content).toBe('{"answerable":true}');
    expect(modelClient.decide).not.toHaveBeenCalled();
    expect(modelClient.chat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'auto',
        jsonMode: true,
        temperature: 0,
        requestContext: {
          organizationId: 'org_1',
          projectId: 'project_1',
          actor: { type: 'system' },
        },
      }),
    );
  });

  it('reports an unavailable Auto Router route as a configuration gap', async () => {
    const modelClient = client({
      chat: vi.fn(async () => {
        throw new GatewayInvokeError(
          'UPSTREAM_NOT_CONFIGURED',
          'no upstream configured for any provider matching the requested model',
          404,
        );
      }),
    });

    await expect(
      model(modelClient).propose({
        projectId: 'project_1',
        prompt: PROMPT,
        context: null,
        evidence: [{ kind: 'memory', ref: 'm1', excerpt: 'Use pnpm.' }],
      }),
    ).rejects.toThrow('Auto Router is not ready.');
  });

  it('propagates other model failures unchanged', async () => {
    const modelClient = client({
      chat: vi.fn(async () => {
        throw new GatewayInvokeError('UPSTREAM_TIMEOUT', 'upstream timed out', 504);
      }),
    });

    await expect(
      model(modelClient).propose({
        projectId: 'project_1',
        prompt: PROMPT,
        context: null,
        evidence: [{ kind: 'memory', ref: 'm1', excerpt: 'Use pnpm.' }],
      }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_TIMEOUT' });
  });
});
