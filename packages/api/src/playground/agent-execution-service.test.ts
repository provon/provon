import { describe, expect, it, vi } from 'vitest';
import type { RequestContext } from '@provon/auth/request-context';
import type {
  AppendAgentExecutionEventInput,
  CreateAgentExecutionInput,
  UpdateAgentExecutionInput,
  AgentExecution,
  AgentExecutionEvent,
  PlaygroundAgent,
  PlaygroundStore,
} from '@provon/playground/playground';
import { AgentExecutionService } from './agent-execution-service.js';

const context: RequestContext = {
  organizationId: 'org_1',
  projectId: 'project_1',
  actor: {
    type: 'user',
    userId: 'user_1',
    workspace: { canCreateOrganizations: false, organizations: [] },
  },
};

const agent: PlaygroundAgent = {
  id: 'agent_1',
  playground_id: 'pg_1',
  project_id: 'project_1',
  model: 'openai/test',
  request: { messages: [{ role: 'user', content: 'Search.' }], params: {} },
  execution_limits: {
    max_steps: 4,
    max_tool_calls: 4,
    timeout_ms: 10_000,
    max_tool_result_chars: 10_000,
  },
  created_at: 1,
  updated_at: 1,
};

const playground = {
  id: 'pg_1',
  project_id: 'project_1',
  label: 'Canvas',
  enabled_tool_names: ['web_search'],
  created_at: 1,
  updated_at: 1,
};

function makeStore() {
  const events: AgentExecutionEvent[] = [];
  let execution: AgentExecution | null = null;
  const store = {
    async getPlayground() {
      return playground;
    },
    async createExecution(input: CreateAgentExecutionInput) {
      execution = {
        id: 'execution_1',
        project_id: input.projectId,
        agent_id: input.agentId,
        status: 'queued',
        snapshot: input.snapshot,
        metrics: { model_calls: 0, tool_calls: 0, duration_ms: null },
        final_output: null,
        error: null,
        created_at: 1,
        started_at: null,
        completed_at: null,
        updated_at: 1,
      };
      return execution;
    },
    async updateExecution(_projectId: string, _id: string, patch: UpdateAgentExecutionInput) {
      execution = { ...execution!, ...snakePatch(patch) };
      return execution;
    },
    async appendExecutionEvent(input: AppendAgentExecutionEventInput) {
      const event = {
        id: `event_${events.length}`,
        project_id: input.projectId,
        execution_id: input.executionId,
        sequence: input.sequence,
        kind: input.kind,
        payload: input.payload,
        created_at: input.sequence,
      } as AgentExecutionEvent;
      events.push(event);
      return event;
    },
  } as unknown as PlaygroundStore;
  return { store, events, execution: () => execution! };
}

describe('AgentExecutionService', () => {
  it('executes a model-tool-model loop and stores structured events', async () => {
    const harness = makeStore();
    const modelResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'web_search', arguments: '{"query":"provon"}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'Final answer.', tool_calls: [] } }] },
    ];
    const execute = vi.fn(async () => ({
      requestId: 'request',
      response: Response.json(modelResponses.shift()),
    }));
    const invokeTool = vi.fn(async () => ({
      content: [{ type: 'text' as const, text: '{"results":[]}' }],
      isError: false,
    }));
    const service = new AgentExecutionService({
      store: harness.store,
      executionClient: { execute },
      mcpToolGateway: {
        scope: () => ({
          async isEnabled() {
            return true;
          },
          async listTools() {
            return [
              {
                id: 'tool_1',
                organizationId: 'org_1',
                projectId: 'project_1',
                serverId: null,
                source: 'hosted',
                normalizedToolName: 'web_search',
                title: 'Web search',
                description: 'Search.',
                inputSchema: { type: 'object' },
                publishState: 'published',
                catalogVersion: 1,
                lastSyncedAt: null,
              },
            ];
          },
          async describeTool() {
            return null;
          },
          invokeTool,
        }),
      },
      now: (() => {
        let now = 10;
        return () => now++;
      })(),
    });

    const result = await service.execute({ requestContext: context, playgroundId: 'pg_1', agent });
    expect(result.status).toBe('completed');
    expect(result.final_output).toBe('Final answer.');
    expect(result.metrics).toMatchObject({ model_calls: 2, tool_calls: 1 });
    expect(invokeTool).toHaveBeenCalledWith('web_search', { query: 'provon' });
    expect(harness.events.map((event) => event.kind)).toEqual([
      'execution.started',
      'model.started',
      'model.completed',
      'tool.call.started',
      'tool.call.completed',
      'model.started',
      'model.completed',
      'assistant.output',
      'execution.completed',
    ]);
  });

  it('echoes assistant tool-call arguments back as a parsed JSON object on the follow-up turn', async () => {
    const harness = makeStore();
    const modelResponses = [
      {
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'web_search', arguments: '{"query":"provon"}' },
                },
              ],
            },
          },
        ],
      },
      { choices: [{ message: { content: 'Final answer.', tool_calls: [] } }] },
    ];
    const execute = vi.fn(async () => ({
      requestId: 'request',
      response: Response.json(modelResponses.shift()),
    }));
    const service = new AgentExecutionService({
      store: harness.store,
      executionClient: { execute },
      mcpToolGateway: {
        scope: () => ({
          async isEnabled() {
            return true;
          },
          async listTools() {
            return [];
          },
          async describeTool() {
            return null;
          },
          async invokeTool() {
            return { content: [{ type: 'text' as const, text: 'ok' }], isError: false };
          },
        }),
      },
    });

    await service.execute({ requestContext: context, playgroundId: 'pg_1', agent });

    const secondCallBody = execute.mock.calls[1][0].body as {
      messages: Array<Record<string, unknown>>;
    };
    const assistantEcho = secondCallBody.messages.find(
      (message) => message.role === 'assistant',
    ) as { tool_calls?: Array<{ function: { arguments: unknown } }> };
    expect(assistantEcho.tool_calls?.[0].function.arguments).toEqual({ query: 'provon' });
  });
});

function snakePatch(patch: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.metrics !== undefined ? { metrics: patch.metrics } : {}),
    ...(patch.finalOutput !== undefined ? { final_output: patch.finalOutput } : {}),
    ...(patch.error !== undefined ? { error: patch.error } : {}),
    ...(patch.startedAt !== undefined ? { started_at: patch.startedAt } : {}),
    ...(patch.completedAt !== undefined ? { completed_at: patch.completedAt } : {}),
  };
}
