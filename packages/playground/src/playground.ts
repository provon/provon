/**
 * Agent Playground domain model.
 *
 * A Playground is a project-scoped comparison canvas. A PlaygroundAgent is a
 * durable, editable column configuration; AgentExecution is one immutable
 * execution attempt with an append-only event trace.
 */

export type PlaygroundJsonValue =
  | string
  | number
  | boolean
  | null
  | PlaygroundJsonValue[]
  | { [key: string]: PlaygroundJsonValue };

export type PlaygroundMessageRole = 'system' | 'user' | 'assistant';

export interface PlaygroundMessage {
  role: PlaygroundMessageRole;
  content: string;
}

export interface PlaygroundModelParams {
  temperature?: number | null;
  top_p?: number | null;
  max_tokens?: number | null;
}

export interface PlaygroundAgentRequest {
  system_prompt?: string | null;
  messages: PlaygroundMessage[];
  params: PlaygroundModelParams;
}

export interface PlaygroundModelResult {
  output: string;
  duration_ms?: number;
}

export interface AgentExecutionLimits {
  max_steps: number;
  max_tool_calls: number;
  timeout_ms: number;
  max_tool_result_chars: number;
}

/**
 * The tool selection is canvas-scoped: every agent column in a Playground runs
 * against the same set of tools, so a comparison differs only in the model.
 */
export const DEFAULT_PLAYGROUND_ENABLED_TOOLS = ['web_search'] as const;

export const DEFAULT_AGENT_EXECUTION_LIMITS: AgentExecutionLimits = {
  max_steps: 8,
  max_tool_calls: 12,
  timeout_ms: 120_000,
  max_tool_result_chars: 50_000,
};

export function defaultPlaygroundEnabledTools(): string[] {
  return [...DEFAULT_PLAYGROUND_ENABLED_TOOLS];
}

/** Keep only non-empty string tool names and de-duplicate, preserving order. */
export function normalizeEnabledToolNames(value: readonly string[] | null | undefined): string[] {
  if (!value) return [];
  return [
    ...new Set(
      value.filter((name): name is string => typeof name === 'string' && name.trim().length > 0),
    ),
  ];
}

export interface Playground {
  id: string;
  project_id: string;
  label: string;
  enabled_tool_names: string[];
  created_at: number;
  updated_at: number;
}

export interface PlaygroundAgent {
  id: string;
  playground_id: string;
  project_id: string;
  model: string;
  request: PlaygroundAgentRequest;
  execution_limits: AgentExecutionLimits;
  created_at: number;
  updated_at: number;
}

export type AgentExecutionStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'limit_reached';

export interface AgentToolSnapshot {
  name: string;
  title: string;
  description: string;
  input_schema: Record<string, unknown>;
  catalog_version: number;
}

export interface AgentExecutionSnapshot {
  model: string;
  request: PlaygroundAgentRequest;
  tools: AgentToolSnapshot[];
  limits: AgentExecutionLimits;
}

export interface AgentExecutionMetrics {
  model_calls: number;
  tool_calls: number;
  duration_ms: number | null;
}

export interface AgentExecution {
  id: string;
  project_id: string;
  agent_id: string;
  status: AgentExecutionStatus;
  snapshot: AgentExecutionSnapshot;
  metrics: AgentExecutionMetrics;
  final_output: string | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  completed_at: number | null;
  updated_at: number;
}

export type AgentExecutionEventKind =
  | 'execution.started'
  | 'model.started'
  | 'model.completed'
  | 'tool.call.started'
  | 'tool.call.completed'
  | 'tool.call.failed'
  | 'assistant.output'
  | 'execution.completed'
  | 'execution.failed'
  | 'execution.limit_reached'
  | 'execution.cancelled';

export interface AgentExecutionEvent {
  id: string;
  project_id: string;
  execution_id: string;
  sequence: number;
  kind: AgentExecutionEventKind;
  payload: Record<string, PlaygroundJsonValue>;
  created_at: number;
}

export interface CreatePlaygroundInput {
  projectId: string;
  label: string;
  enabledToolNames?: string[];
}

export interface UpdatePlaygroundInput {
  label?: string;
  enabledToolNames?: string[];
}

export interface CreatePlaygroundAgentInput {
  playgroundId: string;
  projectId: string;
  model: string;
  request: PlaygroundAgentRequest;
  executionLimits?: AgentExecutionLimits;
}

export interface UpdatePlaygroundAgentInput {
  model?: string;
  request?: PlaygroundAgentRequest;
  executionLimits?: AgentExecutionLimits;
}

export interface CreateAgentExecutionInput {
  projectId: string;
  agentId: string;
  snapshot: AgentExecutionSnapshot;
}

export interface UpdateAgentExecutionInput {
  status?: AgentExecutionStatus;
  metrics?: AgentExecutionMetrics;
  finalOutput?: string | null;
  error?: string | null;
  startedAt?: number | null;
  completedAt?: number | null;
}

export interface AppendAgentExecutionEventInput {
  projectId: string;
  executionId: string;
  sequence: number;
  kind: AgentExecutionEventKind;
  payload: Record<string, PlaygroundJsonValue>;
}

export interface PlaygroundStore {
  createPlayground(input: CreatePlaygroundInput): Promise<Playground>;
  getPlayground(projectId: string, playgroundId: string): Promise<Playground | null>;
  listPlaygrounds(projectId: string): Promise<Playground[]>;
  updatePlayground(
    projectId: string,
    playgroundId: string,
    patch: UpdatePlaygroundInput,
  ): Promise<Playground>;
  deletePlayground(projectId: string, playgroundId: string): Promise<void>;

  createAgent(input: CreatePlaygroundAgentInput): Promise<PlaygroundAgent>;
  getAgent(projectId: string, agentId: string): Promise<PlaygroundAgent | null>;
  listAgents(projectId: string, playgroundId: string): Promise<PlaygroundAgent[]>;
  updateAgent(
    projectId: string,
    agentId: string,
    patch: UpdatePlaygroundAgentInput,
  ): Promise<PlaygroundAgent>;
  deleteAgent(projectId: string, agentId: string): Promise<void>;

  createExecution(input: CreateAgentExecutionInput): Promise<AgentExecution>;
  getExecution(projectId: string, executionId: string): Promise<AgentExecution | null>;
  listExecutions(projectId: string, agentId: string): Promise<AgentExecution[]>;
  updateExecution(
    projectId: string,
    executionId: string,
    patch: UpdateAgentExecutionInput,
  ): Promise<AgentExecution>;
  appendExecutionEvent(input: AppendAgentExecutionEventInput): Promise<AgentExecutionEvent>;
  listExecutionEvents(projectId: string, executionId: string): Promise<AgentExecutionEvent[]>;
}

export interface ModelToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

/** Build an OpenAI-compatible chat-completion body from an Agent configuration. */
export function buildAgentModelRequestBody(
  request: PlaygroundAgentRequest,
  options: { stream?: boolean; tools?: ModelToolDefinition[] } = {},
): Record<string, PlaygroundJsonValue> {
  const messages: PlaygroundJsonValue[] = [];
  if (request.system_prompt?.trim()) {
    messages.push({ role: 'system', content: request.system_prompt.trim() });
  }
  for (const message of request.messages) {
    messages.push({ role: message.role, content: message.content });
  }

  const body: Record<string, PlaygroundJsonValue> = { messages };
  const params = request.params;
  if (params.temperature !== null && params.temperature !== undefined) {
    body.temperature = params.temperature;
  }
  if (params.top_p !== null && params.top_p !== undefined) body.top_p = params.top_p;
  if (params.max_tokens !== null && params.max_tokens !== undefined) {
    body.max_tokens = params.max_tokens;
  }
  if (options.tools?.length) {
    body.tools = options.tools as unknown as PlaygroundJsonValue;
    body.tool_choice = 'auto';
  }
  if (options.stream) body.stream = true;
  return body;
}
