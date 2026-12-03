import { describe, expect, it, vi } from 'vitest';
import { SingleTenantAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { createPlaygroundRoutes } from './routes.js';
import type { GatewayExecutionClient } from '../gateway/runtime/execution-client.js';
import type { PlaygroundStore } from '@provon/playground/playground';
import type { McpToolGateway } from '../mcp/tool-gateway.js';

const apiKeyAuthResolver: AuthResolver = {
  async resolve(): Promise<RequestContext> {
    return {
      organizationId: 'test-org',
      projectId: 'test-project',
      actor: {
        type: 'api_key',
        apiKeyId: 'key-test',
        apiKeyCapabilities: ['models:manage', 'workspace:read'],
        apiKeyScope: { type: 'project', orgId: 'test-org', projectId: 'test-project' },
        accessState: 'active',
      },
    };
  },
};

function createApp(
  execute: GatewayExecutionClient['execute'],
  mcpToolGateway: McpToolGateway = {} as McpToolGateway,
) {
  return createPlaygroundRoutes({
    authResolver: new SingleTenantAuthResolver({
      organizationId: 'test-org',
      projectId: 'test-project',
    }),
    playgroundStore: {} as PlaygroundStore,
    executionClient: { execute },
    mcpToolGateway,
  });
}

function createCallableApp(
  execute: GatewayExecutionClient['execute'],
  listTools: () => Promise<
    Array<{
      normalizedToolName: string;
      title: string;
      description: string;
      inputSchema: Record<string, unknown>;
      catalogVersion: number;
    }>
  >,
  invokeTool: () => Promise<never> = async () => {
    throw new Error('invokeTool is not expected in this test');
  },
) {
  const mcpToolGateway = {
    scope: () => ({ listTools, invokeTool }),
  } as unknown as McpToolGateway;
  return createPlaygroundRoutes({
    authResolver: apiKeyAuthResolver,
    playgroundStore: {} as PlaygroundStore,
    executionClient: { execute },
    mcpToolGateway,
  });
}

const decisionBody = {
  model: 'liquid/d1.2',
  request: {
    state: 'Payouts have been failing for three days.',
    questions: {
      urgent: { type: 'noul', instructions: 'Does this convey urgency?' },
    },
  },
};

describe('playground instant decisions', () => {
  it('forwards the typed request to the Gateway decisions endpoint', async () => {
    const execute = vi.fn(async () => ({
      response: Response.json({
        model: 'd1.2',
        answers: { urgent: { type: 'noul', noul: 0.93 } },
        usage: { input_tokens: 42, output_tokens: 0 },
      }),
      requestId: 'request-test',
    }));
    const app = createApp(execute);

    const response = await app.request('/v1/projects/test-project/playgrounds/instant-decisions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(decisionBody),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      model: 'd1.2',
      answers: { urgent: { type: 'noul', noul: 0.93 } },
    });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/decisions',
        body: {
          model: 'liquid/d1.2',
          state: 'Payouts have been failing for three days.',
          questions: {
            urgent: { type: 'noul', instructions: 'Does this convey urgency?' },
          },
        },
      }),
    );
  });

  it('requires a model and questions', async () => {
    const execute = vi.fn();
    const app = createApp(execute);

    const missingModel = await app.request(
      '/v1/projects/test-project/playgrounds/instant-decisions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ request: decisionBody.request }),
      },
    );
    expect(missingModel.status).toBe(400);

    const missingQuestions = await app.request(
      '/v1/projects/test-project/playgrounds/instant-decisions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'liquid/d1.2', request: { state: 'text' } }),
      },
    );
    expect(missingQuestions.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('maps Gateway execution failures to a 502', async () => {
    const app = createApp(async () => {
      throw new Error('no upstream configured');
    });
    const response = await app.request('/v1/projects/test-project/playgrounds/instant-decisions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(decisionBody),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      error: { code: 'gateway_execution_failed', message: 'no upstream configured' },
    });
  });
});

describe('playground tools', () => {
  it('lists the MCP tools the caller can invoke', async () => {
    const app = createCallableApp(vi.fn(), async () => [
      {
        normalizedToolName: 'web_search',
        title: 'Web search',
        description: 'Search the web',
        inputSchema: { type: 'object' },
        catalogVersion: 3,
      },
    ]);

    const response = await app.request('/v1/projects/test-project/playgrounds/tools');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tools: [
        {
          name: 'web_search',
          title: 'Web search',
          description: 'Search the web',
          input_schema: { type: 'object' },
          catalog_version: 3,
        },
      ],
    });
  });
});

describe('playground instant agent executions', () => {
  it('streams a tool-aware run without persisting a canvas', async () => {
    const execute = vi.fn(async () => ({
      response: Response.json({ choices: [{ message: { content: 'Four.' } }] }),
      requestId: 'request-test',
    }));
    const app = createCallableApp(execute, async () => [
      {
        normalizedToolName: 'calculator',
        title: 'Calculator',
        description: 'Does math',
        inputSchema: { type: 'object' },
        catalogVersion: 1,
      },
    ]);

    const response = await app.request(
      '/v1/projects/test-project/playgrounds/instant-agent-executions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'openai/gpt-5-mini',
          request: {
            messages: [{ role: 'user', content: 'What is 2 + 2?' }],
            params: { temperature: 0.2 },
          },
          enabled_tool_names: ['calculator', 'unknown_tool'],
        }),
      },
    );

    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(stream).toContain('event: execution.started');
    expect(stream).toContain('event: assistant.output');
    expect(stream).toContain('event: done');
    expect(stream).toContain('"final_output":"Four."');
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/v1/chat/completions',
        body: expect.objectContaining({
          temperature: 0.2,
          tools: [
            {
              type: 'function',
              function: {
                name: 'calculator',
                description: 'Does math',
                parameters: { type: 'object' },
              },
            },
          ],
        }),
      }),
    );
  });

  it('requires a model before opening the event stream', async () => {
    const execute = vi.fn();
    const app = createCallableApp(execute, async () => []);

    const response = await app.request(
      '/v1/projects/test-project/playgrounds/instant-agent-executions',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ request: { messages: [] } }),
      },
    );

    expect(response.status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });
});
