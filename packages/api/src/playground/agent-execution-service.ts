import type { RequestContext } from '@provon/auth/request-context';
import {
  buildAgentModelRequestBody,
  DEFAULT_AGENT_EXECUTION_LIMITS,
  type AgentExecution,
  type AgentExecutionEvent,
  type AgentExecutionEventKind,
  type AgentExecutionMetrics,
  type AgentExecutionSnapshot,
  type AgentExecutionStatus,
  type AgentToolSnapshot,
  type ModelToolDefinition,
  type PlaygroundAgent,
  type PlaygroundAgentRequest,
  type PlaygroundJsonValue,
  type PlaygroundStore,
} from '@provon/playground/playground';
import { createAgentExecutionId } from '@provon/playground/playground-ids';
import type { JsonValue } from '@provon/telemetry-schema';
import type { GatewayExecutionClient } from '../gateway/runtime/execution-client.js';
import type { McpToolGateway, McpToolCaller } from '../mcp/tool-gateway.js';
import { mcpCallerFromRequestContext } from './mcp-caller.js';

interface ChatToolCall {
  id: string;
  name: string;
  arguments: string;
}

interface ChatCompletionMessage {
  content: string;
  toolCalls: ChatToolCall[];
}

export interface AgentExecutionServiceOptions {
  store: PlaygroundStore;
  executionClient: GatewayExecutionClient;
  mcpToolGateway: McpToolGateway;
  now?: () => number;
}

export interface EphemeralAgentExecutionInput {
  requestContext: RequestContext;
  model: string;
  request: PlaygroundAgentRequest;
  /** Tool names selected on the canvas; unknown names are ignored. */
  enabledToolNames: readonly string[];
  signal?: AbortSignal;
  onEvent?: (event: AgentExecutionEvent) => void | Promise<void>;
}

export interface EphemeralAgentExecution {
  id: string;
  status: AgentExecutionStatus;
  final_output: string | null;
  error: string | null;
  metrics: AgentExecutionMetrics;
}

interface AgentRunResult {
  status: Extract<AgentExecutionStatus, 'completed' | 'failed' | 'cancelled' | 'limit_reached'>;
  output: string | null;
  error: string | null;
  metrics: AgentExecutionMetrics;
  completedAt: number;
}

interface AgentRunInput {
  requestContext: RequestContext;
  caller: McpToolCaller;
  executionId: string;
  snapshot: AgentExecutionSnapshot;
  startedAt: number;
  signal?: AbortSignal;
  emit: (
    kind: AgentExecutionEventKind,
    payload: Record<string, PlaygroundJsonValue>,
  ) => Promise<void>;
}

export class AgentExecutionService {
  private readonly now: () => number;

  constructor(private readonly options: AgentExecutionServiceOptions) {
    this.now = options.now ?? Date.now;
  }

  async listTools(context: RequestContext): Promise<AgentToolSnapshot[]> {
    const caller = mcpCallerFromRequestContext(context);
    if (!caller) return [];
    const tools = await this.options.mcpToolGateway.scope(caller).listTools();
    return tools.map((tool) => ({
      name: tool.normalizedToolName,
      title: tool.title,
      description: tool.description,
      input_schema: tool.inputSchema,
      catalog_version: tool.catalogVersion,
    }));
  }

  async execute(input: {
    requestContext: RequestContext;
    playgroundId: string;
    agent: PlaygroundAgent;
    signal?: AbortSignal;
    onEvent?: (event: AgentExecutionEvent) => void | Promise<void>;
  }): Promise<AgentExecution> {
    const caller = mcpCallerFromRequestContext(input.requestContext);
    if (!caller) throw new Error('System actors cannot run Playground agents.');
    const playground = await this.options.store.getPlayground(
      input.requestContext.projectId,
      input.playgroundId,
    );
    if (!playground) throw new Error('Playground not found.');
    const availableTools = await this.listTools(input.requestContext);
    const selected = new Set(playground.enabled_tool_names);
    const tools = availableTools.filter((tool) => selected.has(tool.name));
    const snapshot = {
      model: input.agent.model,
      request: structuredClone(input.agent.request),
      tools,
      limits: { ...input.agent.execution_limits },
    };
    let execution = await this.options.store.createExecution({
      projectId: input.requestContext.projectId,
      agentId: input.agent.id,
      snapshot,
    });

    const startedAt = this.now();
    execution = await this.options.store.updateExecution(
      input.requestContext.projectId,
      execution.id,
      {
        status: 'running',
        startedAt,
      },
    );
    let sequence = 0;
    const emit = async (
      kind: AgentExecutionEventKind,
      payload: Record<string, PlaygroundJsonValue>,
    ): Promise<void> => {
      const event = await this.options.store.appendExecutionEvent({
        projectId: input.requestContext.projectId,
        executionId: execution.id,
        sequence: sequence++,
        kind,
        payload,
      });
      await input.onEvent?.(event);
    };

    await emit('execution.started', { execution_id: execution.id });

    const result = await this.runAgent({
      requestContext: input.requestContext,
      caller,
      executionId: execution.id,
      snapshot,
      startedAt,
      signal: input.signal,
      emit,
    });

    return this.options.store.updateExecution(input.requestContext.projectId, execution.id, {
      status: result.status,
      finalOutput: result.output,
      error: result.error,
      metrics: result.metrics,
      completedAt: result.completedAt,
    });
  }

  /**
   * Run one canvas column without persisting a Playground, Agent, or Execution.
   * The instant chat canvas uses this when MCP tools are selected: executing a
   * tool loop requires a server-side runner, but the run itself is throwaway.
   */
  async executeEphemeral(input: EphemeralAgentExecutionInput): Promise<EphemeralAgentExecution> {
    const caller = mcpCallerFromRequestContext(input.requestContext);
    if (!caller) throw new Error('System actors cannot run Playground agents.');

    const availableTools = await this.listTools(input.requestContext);
    const selected = new Set(input.enabledToolNames);
    const tools = availableTools.filter((tool) => selected.has(tool.name));
    const snapshot: AgentExecutionSnapshot = {
      model: input.model,
      request: structuredClone(input.request),
      tools,
      limits: { ...DEFAULT_AGENT_EXECUTION_LIMITS },
    };
    const startedAt = this.now();
    const executionId = createAgentExecutionId();
    let sequence = 0;
    const emit = async (
      kind: AgentExecutionEventKind,
      payload: Record<string, PlaygroundJsonValue>,
    ): Promise<void> => {
      await input.onEvent?.({
        id: `${executionId}:${sequence}`,
        project_id: input.requestContext.projectId,
        execution_id: executionId,
        sequence: sequence++,
        kind,
        payload,
        created_at: this.now(),
      });
    };

    await emit('execution.started', { execution_id: executionId });

    const result = await this.runAgent({
      requestContext: input.requestContext,
      caller,
      executionId,
      snapshot,
      startedAt,
      signal: input.signal,
      emit,
    });

    return {
      id: executionId,
      status: result.status,
      final_output: result.output,
      error: result.error,
      metrics: result.metrics,
    };
  }

  private async runAgent(input: AgentRunInput): Promise<AgentRunResult> {
    const { snapshot } = input;
    const deadline = input.startedAt + snapshot.limits.timeout_ms;
    let modelCalls = 0;
    let toolCalls = 0;
    const messages = buildAgentModelRequestBody(snapshot.request).messages as PlaygroundJsonValue[];

    try {
      for (let step = 0; step < snapshot.limits.max_steps; step += 1) {
        assertCanContinue(input.signal, deadline, this.now());
        await input.emit('model.started', { step, model: snapshot.model });
        modelCalls += 1;
        const message = await this.callModel(
          input.requestContext,
          snapshot.model,
          messages,
          snapshot.request.params,
          snapshot.tools,
          input.executionId,
          input.signal,
        );
        await input.emit('model.completed', {
          step,
          content: message.content,
          tool_call_count: message.toolCalls.length,
        });

        messages.push({
          role: 'assistant',
          content: message.content || null,
          ...(message.toolCalls.length
            ? {
                tool_calls: message.toolCalls.map((call) => ({
                  id: call.id,
                  type: 'function',
                  function: {
                    name: call.name,
                    // Some local chat templates (e.g. llama.cpp/Qwen3) require the
                    // tool-call arguments echoed back as a parsed JSON object rather
                    // than a JSON-encoded string; parse it when possible.
                    arguments: normalizeToolArguments(call.arguments),
                  },
                })),
              }
            : {}),
        });

        if (message.toolCalls.length === 0) {
          const completedAt = this.now();
          const metrics = metricsOf(modelCalls, toolCalls, input.startedAt, completedAt);
          await input.emit('assistant.output', { output: message.content });
          await input.emit('execution.completed', { output: message.content });
          return {
            status: 'completed',
            output: message.content,
            error: null,
            metrics,
            completedAt,
          };
        }

        if (toolCalls + message.toolCalls.length > snapshot.limits.max_tool_calls) {
          return this.finishAtLimit(
            input.emit,
            modelCalls,
            toolCalls,
            input.startedAt,
            'Maximum tool calls reached.',
          );
        }

        for (const call of message.toolCalls) {
          assertCanContinue(input.signal, deadline, this.now());
          toolCalls += 1;
          await input.emit('tool.call.started', {
            tool_call_id: call.id,
            tool_name: call.name,
            arguments: call.arguments,
          });
          const toolResult = await this.invokeTool(
            input.caller,
            call,
            snapshot.limits.max_tool_result_chars,
          );
          await input.emit(toolResult.isError ? 'tool.call.failed' : 'tool.call.completed', {
            tool_call_id: call.id,
            tool_name: call.name,
            output: toolResult.text,
          });
          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: toolResult.text,
          });
        }
      }

      return this.finishAtLimit(
        input.emit,
        modelCalls,
        toolCalls,
        input.startedAt,
        'Maximum agent steps reached.',
      );
    } catch (error) {
      const completedAt = this.now();
      const message = errorMessage(error);
      const cancelled = isCancellation(error);
      await input.emit(cancelled ? 'execution.cancelled' : 'execution.failed', {
        error: message,
      });
      return {
        status: cancelled ? 'cancelled' : 'failed',
        output: null,
        error: message,
        metrics: metricsOf(modelCalls, toolCalls, input.startedAt, completedAt),
        completedAt,
      };
    }
  }

  private async callModel(
    requestContext: RequestContext,
    model: string,
    messages: PlaygroundJsonValue[],
    params: PlaygroundAgentRequest['params'],
    tools: AgentToolSnapshot[],
    executionId: string,
    signal?: AbortSignal,
  ): Promise<ChatCompletionMessage> {
    const definitions: ModelToolDefinition[] = tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description || tool.title,
        parameters: tool.input_schema,
      },
    }));
    const body = buildAgentModelRequestBody({ messages: [], params }, { tools: definitions });
    body.model = model;
    body.messages = messages;
    const { response } = await this.options.executionClient.execute({
      requestContext,
      body: body as JsonValue,
      path: '/v1/chat/completions',
      headers: { 'x-otel-gen-ai-conversation-id': executionId },
      signal,
    });
    if (!response.ok) {
      throw new Error(`Gateway execution failed with status ${response.status}.`);
    }
    return parseChatCompletion(await response.json());
  }

  private async invokeTool(
    caller: McpToolCaller,
    call: ChatToolCall,
    maxChars: number,
  ): Promise<{ text: string; isError: boolean }> {
    let args: unknown;
    try {
      args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
    } catch {
      return { text: 'Tool arguments were not valid JSON.', isError: true };
    }
    const result = await this.options.mcpToolGateway.scope(caller).invokeTool(call.name, args);
    const text = serializeToolResult(result).slice(0, maxChars);
    return { text, isError: result.isError };
  }

  private async finishAtLimit(
    emit: AgentRunInput['emit'],
    modelCalls: number,
    toolCalls: number,
    startedAt: number,
    reason: string,
  ): Promise<AgentRunResult> {
    const completedAt = this.now();
    await emit('execution.limit_reached', { reason });
    return {
      status: 'limit_reached',
      output: null,
      error: reason,
      metrics: metricsOf(modelCalls, toolCalls, startedAt, completedAt),
      completedAt,
    };
  }
}

function parseChatCompletion(value: unknown): ChatCompletionMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Gateway returned an invalid chat completion.');
  }
  const choices = (value as { choices?: unknown }).choices;
  const message = Array.isArray(choices)
    ? (choices[0] as { message?: unknown } | undefined)?.message
    : null;
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new Error('Gateway completion did not contain an assistant message.');
  }
  const record = message as Record<string, unknown>;
  const content = typeof record.content === 'string' ? record.content : '';
  const rawCalls = Array.isArray(record.tool_calls) ? record.tool_calls : [];
  const toolCalls = rawCalls.flatMap((raw, index): ChatToolCall[] => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
    const source = raw as Record<string, unknown>;
    const fn = source.function;
    if (!fn || typeof fn !== 'object' || Array.isArray(fn)) return [];
    const functionRecord = fn as Record<string, unknown>;
    if (typeof functionRecord.name !== 'string') return [];
    return [
      {
        id: typeof source.id === 'string' ? source.id : `tool-call-${index}`,
        name: functionRecord.name,
        arguments: typeof functionRecord.arguments === 'string' ? functionRecord.arguments : '{}',
      },
    ];
  });
  return { content, toolCalls };
}

function serializeToolResult(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Tool-call arguments arrive from a model as a JSON-encoded string. When echoed
 * back on a follow-up turn, local llama.cpp chat templates (notably Qwen3)
 * expect a parsed JSON value and raise "Can only get item pairs from a mapping"
 * on a string. Parse valid JSON; fall back to the raw string otherwise.
 */
function normalizeToolArguments(raw: string): PlaygroundJsonValue {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return normalizedArgumentsValue(parsed);
  } catch {
    return raw;
  }
}

function normalizedArgumentsValue(value: unknown): PlaygroundJsonValue {
  if (value === null) return null;
  if (typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(normalizedArgumentsValue);
  }
  if (typeof value === 'object') {
    const record: Record<string, PlaygroundJsonValue> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      record[key] = normalizedArgumentsValue(entry);
    }
    return record;
  }
  return String(value);
}

function metricsOf(
  modelCalls: number,
  toolCalls: number,
  startedAt: number,
  completedAt: number,
): AgentExecutionMetrics {
  return { model_calls: modelCalls, tool_calls: toolCalls, duration_ms: completedAt - startedAt };
}

function assertCanContinue(signal: AbortSignal | undefined, deadline: number, now: number): void {
  if (signal?.aborted) throw new DOMException('Agent execution was cancelled.', 'AbortError');
  if (now >= deadline) throw new DOMException('Agent execution timed out.', 'TimeoutError');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isCancellation(error: unknown): boolean {
  return (
    error instanceof DOMException && (error.name === 'AbortError' || error.name === 'TimeoutError')
  );
}
