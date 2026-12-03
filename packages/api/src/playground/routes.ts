import { Hono } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  DEFAULT_AGENT_EXECUTION_LIMITS,
  normalizeEnabledToolNames,
  type AgentExecutionLimits,
  type CreatePlaygroundAgentInput,
  type CreatePlaygroundInput,
  type PlaygroundAgentRequest,
  type PlaygroundStore,
  type UpdatePlaygroundAgentInput,
  type UpdatePlaygroundInput,
} from '@provon/playground/playground';
import type { JsonValue } from '@provon/telemetry-schema';
import type { GatewayExecutionClient } from '../gateway/runtime/execution-client.js';
import type { McpToolGateway } from '../mcp/tool-gateway.js';
import { badRequestResponse, jsonErrorResponse, notFoundResponse } from '../http/hono/responses.js';
import { optionalString } from '../http/request/payload.js';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { AgentExecutionService } from './agent-execution-service.js';

export interface PlaygroundRoutesOptions {
  authResolver?: AuthResolver;
  playgroundStore: PlaygroundStore;
  executionClient: GatewayExecutionClient;
  mcpToolGateway: McpToolGateway;
}

const activeExecutions = new Map<string, AbortController>();

export function createPlaygroundRoutes(opts: PlaygroundRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const agentExecutionService = new AgentExecutionService({
    store: opts.playgroundStore,
    executionClient: opts.executionClient,
    mcpToolGateway: opts.mcpToolGateway,
  });

  app.get('/v1/projects/:projectId/playgrounds', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireRead(context);
    if (denied) return denied;
    return c.json({ playgrounds: await opts.playgroundStore.listPlaygrounds(context.projectId) });
  });

  app.post('/v1/projects/:projectId/playgrounds', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const body = await readJson<{ label?: unknown; enabled_tool_names?: unknown }>(c.req.raw);
    const input: CreatePlaygroundInput = {
      projectId: context.projectId,
      label: optionalString(body?.label) ?? 'New Agent Playground',
      ...(Array.isArray(body?.enabled_tool_names)
        ? {
            enabledToolNames: normalizeEnabledToolNames(
              body.enabled_tool_names.filter((item): item is string => typeof item === 'string'),
            ),
          }
        : {}),
    };
    return c.json({ playground: await opts.playgroundStore.createPlayground(input) }, 201);
  });

  app.get('/v1/projects/:projectId/playgrounds/tools', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireRead(context);
    if (denied) return denied;
    return c.json({ tools: await agentExecutionService.listTools(context) });
  });

  app.get('/v1/projects/:projectId/playgrounds/:playgroundId', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireRead(context);
    if (denied) return denied;
    const playground = await opts.playgroundStore.getPlayground(
      context.projectId,
      c.req.param('playgroundId'),
    );
    if (!playground) return notFoundResponse('Playground not found.');
    const agents = await opts.playgroundStore.listAgents(context.projectId, playground.id);
    return c.json({ playground, agents });
  });

  app.patch('/v1/projects/:projectId/playgrounds/:playgroundId', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const body = await readJson<{ label?: unknown; enabled_tool_names?: unknown }>(c.req.raw);
    const patch: UpdatePlaygroundInput = {};
    const label = optionalString(body?.label);
    if (label !== null) patch.label = label;
    if (Array.isArray(body?.enabled_tool_names)) {
      patch.enabledToolNames = normalizeEnabledToolNames(
        body.enabled_tool_names.filter((item): item is string => typeof item === 'string'),
      );
    }
    if (Object.keys(patch).length === 0) {
      return badRequestResponse('label or enabled_tool_names is required');
    }
    try {
      return c.json({
        playground: await opts.playgroundStore.updatePlayground(
          context.projectId,
          c.req.param('playgroundId'),
          patch,
        ),
      });
    } catch (error) {
      return notFoundResponse(errorMessage(error));
    }
  });

  app.delete('/v1/projects/:projectId/playgrounds/:playgroundId', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    await opts.playgroundStore.deletePlayground(context.projectId, c.req.param('playgroundId'));
    return c.json({ ok: true });
  });

  app.get('/v1/projects/:projectId/playgrounds/:playgroundId/tools', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireRead(context);
    if (denied) return denied;
    return c.json({ tools: await agentExecutionService.listTools(context) });
  });

  app.post('/v1/projects/:projectId/playgrounds/:playgroundId/agents', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const playgroundId = c.req.param('playgroundId');
    if (!(await opts.playgroundStore.getPlayground(context.projectId, playgroundId))) {
      return notFoundResponse('Playground not found.');
    }
    const body = await readJson<Record<string, unknown>>(c.req.raw);
    const model = optionalString(body?.model);
    if (!model) return badRequestResponse('model is required');
    const input: CreatePlaygroundAgentInput = {
      projectId: context.projectId,
      playgroundId,
      model,
      request: normalizeAgentRequest(body?.request),
      executionLimits: normalizeExecutionLimits(body?.execution_limits),
    };
    return c.json({ agent: await opts.playgroundStore.createAgent(input) }, 201);
  });

  app.patch('/v1/projects/:projectId/playgrounds/:playgroundId/agents/:agentId', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const body = await readJson<Record<string, unknown>>(c.req.raw);
    const patch: UpdatePlaygroundAgentInput = {};
    const model = optionalString(body?.model);
    if (model !== null) patch.model = model;
    if (body?.request !== undefined) patch.request = normalizeAgentRequest(body.request);
    if (body?.execution_limits !== undefined) {
      patch.executionLimits = normalizeExecutionLimits(body.execution_limits);
    }
    if (Object.keys(patch).length === 0) return badRequestResponse('No updatable field supplied.');
    try {
      return c.json({
        agent: await opts.playgroundStore.updateAgent(
          context.projectId,
          c.req.param('agentId'),
          patch,
        ),
      });
    } catch (error) {
      return notFoundResponse(errorMessage(error));
    }
  });

  app.delete('/v1/projects/:projectId/playgrounds/:playgroundId/agents/:agentId', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    await opts.playgroundStore.deleteAgent(context.projectId, c.req.param('agentId'));
    return c.json({ ok: true });
  });

  app.get(
    '/v1/projects/:projectId/playgrounds/:playgroundId/agents/:agentId/executions',
    async (c) => {
      const context = await resolveRequestContext(
        authResolver,
        c.req.raw,
        c.req.param('projectId'),
      );
      if (isResponse(context)) return context;
      const denied = requireRead(context);
      if (denied) return denied;
      return c.json({
        executions: await opts.playgroundStore.listExecutions(
          context.projectId,
          c.req.param('agentId'),
        ),
      });
    },
  );

  app.get(
    '/v1/projects/:projectId/playgrounds/:playgroundId/executions/:executionId',
    async (c) => {
      const context = await resolveRequestContext(
        authResolver,
        c.req.raw,
        c.req.param('projectId'),
      );
      if (isResponse(context)) return context;
      const denied = requireRead(context);
      if (denied) return denied;
      const execution = await opts.playgroundStore.getExecution(
        context.projectId,
        c.req.param('executionId'),
      );
      if (!execution) return notFoundResponse('Agent execution not found.');
      const events = await opts.playgroundStore.listExecutionEvents(
        context.projectId,
        execution.id,
      );
      return c.json({ execution, events });
    },
  );

  app.post(
    '/v1/projects/:projectId/playgrounds/:playgroundId/agents/:agentId/executions',
    async (c) => {
      const context = await resolveRequestContext(
        authResolver,
        c.req.raw,
        c.req.param('projectId'),
      );
      if (isResponse(context)) return context;
      const denied = requireWrite(context);
      if (denied) return denied;
      const agent = await opts.playgroundStore.getAgent(context.projectId, c.req.param('agentId'));
      if (!agent || agent.playground_id !== c.req.param('playgroundId')) {
        return notFoundResponse('Playground agent not found.');
      }

      const controller = new AbortController();
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(target) {
          try {
            const execution = await agentExecutionService.execute({
              requestContext: context,
              playgroundId: c.req.param('playgroundId'),
              agent,
              signal: controller.signal,
              async onEvent(event) {
                activeExecutions.set(event.execution_id, controller);
                target.enqueue(
                  encoder.encode(`event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`),
                );
              },
            });
            target.enqueue(
              encoder.encode(`event: done\ndata: ${JSON.stringify({ execution })}\n\n`),
            );
          } catch (error) {
            target.enqueue(
              encoder.encode(
                `event: execution.failed\ndata: ${JSON.stringify({ error: errorMessage(error) })}\n\n`,
              ),
            );
          } finally {
            for (const [id, activeController] of activeExecutions.entries()) {
              if (activeController === controller) activeExecutions.delete(id);
            }
            target.close();
          }
        },
        cancel() {
          controller.abort();
        },
      });
      return new Response(stream, {
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
        },
      });
    },
  );

  app.post(
    '/v1/projects/:projectId/playgrounds/:playgroundId/executions/:executionId/cancel',
    async (c) => {
      const context = await resolveRequestContext(
        authResolver,
        c.req.raw,
        c.req.param('projectId'),
      );
      if (isResponse(context)) return context;
      const denied = requireWrite(context);
      if (denied) return denied;
      activeExecutions.get(c.req.param('executionId'))?.abort();
      return c.json({ ok: true });
    },
  );

  app.post('/v1/projects/:projectId/playgrounds/instant-executions', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const body = await readJson<Record<string, unknown>>(c.req.raw);
    const model = optionalString(body?.model);
    if (!model) return badRequestResponse('model is required');
    const request = normalizeAgentRequest(body?.request);
    const payload: Record<string, JsonValue> = {
      model,
      messages: [
        ...(request.system_prompt
          ? [{ role: 'system', content: request.system_prompt } as JsonValue]
          : []),
        ...(request.messages as unknown as JsonValue[]),
      ],
      ...(body?.stream === true ? { stream: true } : {}),
      ...(request.params as Record<string, JsonValue>),
    };
    try {
      const { response } = await opts.executionClient.execute({
        requestContext: context,
        body: payload,
        path: '/v1/chat/completions',
        signal: c.req.raw.signal,
      });
      return new Response(response.body, { status: response.status, headers: response.headers });
    } catch (error) {
      return jsonErrorResponse(502, 'gateway_execution_failed', errorMessage(error));
    }
  });

  app.post('/v1/projects/:projectId/playgrounds/instant-agent-executions', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const body = await readJson<Record<string, unknown>>(c.req.raw);
    const model = optionalString(body?.model);
    if (!model) return badRequestResponse('model is required');
    const request = normalizeAgentRequest(body?.request);
    const enabledToolNames = Array.isArray(body?.enabled_tool_names)
      ? normalizeEnabledToolNames(
          body.enabled_tool_names.filter((item): item is string => typeof item === 'string'),
        )
      : [];

    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(target) {
        let closed = false;
        const send = (eventName: string, data: unknown) => {
          if (closed) return;
          try {
            target.enqueue(
              encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`),
            );
          } catch {
            closed = true;
          }
        };
        try {
          const execution = await agentExecutionService.executeEphemeral({
            requestContext: context,
            model,
            request,
            enabledToolNames,
            signal: controller.signal,
            onEvent(event) {
              send(event.kind, event);
            },
          });
          send('done', { execution });
        } catch (error) {
          send('execution.failed', { error: errorMessage(error) });
        } finally {
          closed = true;
          try {
            target.close();
          } catch {
            // The client already cancelled the stream.
          }
        }
      },
      cancel() {
        controller.abort();
      },
    });
    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
      },
    });
  });

  app.post('/v1/projects/:projectId/playgrounds/instant-decisions', async (c) => {
    const context = await resolveRequestContext(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(context)) return context;
    const denied = requireWrite(context);
    if (denied) return denied;
    const body = await readJson<Record<string, unknown>>(c.req.raw);
    const model = optionalString(body?.model);
    if (!model) return badRequestResponse('model is required');
    const request = isRecord(body?.request) ? body.request : null;
    if (!request) return badRequestResponse('request is required');
    if (!isRecord(request.questions)) return badRequestResponse('request.questions is required');
    const { model: _ignoredModel, ...requestBody } = request;
    void _ignoredModel;
    try {
      const { response } = await opts.executionClient.execute({
        requestContext: context,
        body: { model, ...requestBody } as Record<string, JsonValue>,
        path: '/decisions',
        signal: c.req.raw.signal,
      });
      return new Response(response.body, { status: response.status, headers: response.headers });
    } catch (error) {
      return jsonErrorResponse(502, 'gateway_execution_failed', errorMessage(error));
    }
  });

  return app;
}

function requireRead(context: Parameters<typeof requireApiKeyCapabilityOrProjectPermission>[0]) {
  return requireApiKeyCapabilityOrProjectPermission(context, 'workspace:read', 'project:data:read');
}

function requireWrite(context: Parameters<typeof requireApiKeyCapabilityOrProjectPermission>[0]) {
  return requireApiKeyCapabilityOrProjectPermission(context, 'models:manage', 'project:data:write');
}

function normalizeAgentRequest(value: unknown): PlaygroundAgentRequest {
  if (!isRecord(value)) return { messages: [], params: {} };
  const messages = Array.isArray(value.messages)
    ? value.messages.flatMap((entry): PlaygroundAgentRequest['messages'] => {
        if (!isRecord(entry)) return [];
        const role = entry.role;
        if (role !== 'system' && role !== 'user' && role !== 'assistant') return [];
        return typeof entry.content === 'string' ? [{ role, content: entry.content }] : [];
      })
    : [];
  const params: PlaygroundAgentRequest['params'] = {};
  if (isRecord(value.params)) {
    for (const key of ['temperature', 'top_p', 'max_tokens'] as const) {
      const field = value.params[key];
      if (typeof field === 'number' && Number.isFinite(field)) params[key] = field;
      else if (field === null) params[key] = null;
    }
  }
  return {
    system_prompt: optionalString(value.system_prompt) ?? null,
    messages,
    params,
  };
}

function normalizeExecutionLimits(value: unknown): AgentExecutionLimits {
  if (!isRecord(value)) return { ...DEFAULT_AGENT_EXECUTION_LIMITS };
  return {
    max_steps: boundedInteger(value.max_steps, 1, 32, DEFAULT_AGENT_EXECUTION_LIMITS.max_steps),
    max_tool_calls: boundedInteger(
      value.max_tool_calls,
      0,
      64,
      DEFAULT_AGENT_EXECUTION_LIMITS.max_tool_calls,
    ),
    timeout_ms: boundedInteger(
      value.timeout_ms,
      1_000,
      600_000,
      DEFAULT_AGENT_EXECUTION_LIMITS.timeout_ms,
    ),
    max_tool_result_chars: boundedInteger(
      value.max_tool_result_chars,
      1_000,
      200_000,
      DEFAULT_AGENT_EXECUTION_LIMITS.max_tool_result_chars,
    ),
  };
}

function boundedInteger(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function readJson<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
