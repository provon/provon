import type {
  AgentInfo,
  ConversationMessage,
  EvaluateToolCallInput,
  GuardrailEvaluationRequest,
  PendingToolCallRequest,
  ProjectInstructionRequest,
  RuntimeRequest,
  TranscriptEntryRequest,
  WorkspaceRequest,
} from './types.js';

/**
 * Maps the friendly camelCase call input onto the canonical incremental
 * evaluation envelope enforced by the unified evaluation endpoint parser.
 *
 * The request only carries the new `delta` entries for the stable
 * `conversationId`; cursor persistence is owned by the caller (or by
 * {@link GuardSession}).
 *
 * This function is pure and exported so host adapters and tests can inspect
 * the exact wire payload without performing a request.
 */
export function buildGuardrailEvaluationRequest(
  input: EvaluateToolCallInput,
): GuardrailEvaluationRequest {
  const request: GuardrailEvaluationRequest = {
    conversationId: input.conversationId,
    toolCall: buildPendingToolCallRequest(input),
  };

  if (input.cursor !== undefined) request.cursor = input.cursor;
  if (input.source !== undefined) request.source = input.source;
  if (input.delta !== undefined) request.delta = input.delta.map(toTranscriptEntry);
  if (input.retainedUserInstructions !== undefined) {
    request.retainedUserInstructions = input.retainedUserInstructions;
  }
  if (input.isCompacted !== undefined) request.isCompacted = input.isCompacted;

  if (input.runtime !== undefined) request.runtime = toRuntimeRequest(input.runtime);
  if (input.agent !== undefined) request.agent = toAgentRequest(input.agent);
  if (input.workspace !== undefined) request.workspace = toWorkspaceRequest(input.workspace);
  if (input.projectInstructions !== undefined) {
    request.projectInstructions = input.projectInstructions.map(toProjectInstructionRequest);
  }

  return request;
}

/** Maps the friendly tool fields onto the exact pending tool call shape. */
export function buildPendingToolCallRequest(input: {
  name: string;
  kind?: string;
  arguments?: unknown;
  callId?: string;
  cwd?: string;
  justification?: string;
  mcp?: PendingToolCallRequest['mcp'];
  network?: PendingToolCallRequest['network'];
  files?: string[];
  argumentsTruncated?: boolean;
}): PendingToolCallRequest {
  return {
    kind: (input.kind ?? 'native_tool') as PendingToolCallRequest['kind'],
    name: input.name,
    ...(input.callId !== undefined ? { callId: input.callId } : {}),
    ...(input.arguments !== undefined ? { arguments: input.arguments } : {}),
    ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
    ...(input.justification !== undefined ? { justification: input.justification } : {}),
    ...(input.mcp !== undefined ? { mcp: input.mcp } : {}),
    ...(input.network !== undefined ? { network: input.network } : {}),
    ...(input.files !== undefined ? { files: input.files } : {}),
    ...(input.argumentsTruncated !== undefined
      ? { argumentsTruncated: input.argumentsTruncated }
      : {}),
  };
}

/**
 * The friendly transcript only distinguishes user and assistant turns. Direct
 * user messages are the authoritative authorization evidence, so they are
 * tagged `root_user`. Parent-agent or automation messages should be sent
 * through the raw {@link GuardrailEvaluationRequest} escape hatch.
 *
 * A stable message `id` is forwarded when present so the server can de-duplicate
 * retried delta deliveries.
 */
export function toTranscriptEntry(message: ConversationMessage): TranscriptEntryRequest {
  const id = message.id !== undefined ? { id: message.id } : {};
  if (message.role === 'user') {
    return { ...id, kind: 'user', source: 'root_user', text: message.content };
  }
  return { ...id, kind: 'assistant', text: message.content };
}

function toRuntimeRequest(runtime: NonNullable<EvaluateToolCallInput['runtime']>): RuntimeRequest {
  return {
    ...(runtime.sandboxMode !== undefined ? { sandboxMode: runtime.sandboxMode } : {}),
    ...(runtime.approvalPolicy !== undefined ? { approvalPolicy: runtime.approvalPolicy } : {}),
    ...(runtime.network !== undefined ? { network: runtime.network } : {}),
  };
}

function toAgentRequest(agent: AgentInfo): GuardrailEvaluationRequest['agent'] {
  return {
    ...(agent.origin !== undefined ? { origin: agent.origin } : {}),
    ...(agent.delegationDepth !== undefined ? { delegationDepth: agent.delegationDepth } : {}),
    ...(agent.agentName !== undefined ? { agentName: agent.agentName } : {}),
    ...(agent.agentId !== undefined ? { agentId: agent.agentId } : {}),
    ...(agent.rootSessionId !== undefined ? { rootSessionId: agent.rootSessionId } : {}),
    ...(agent.parentSessionId !== undefined ? { parentSessionId: agent.parentSessionId } : {}),
  };
}

function toWorkspaceRequest(
  workspace: NonNullable<EvaluateToolCallInput['workspace']>,
): WorkspaceRequest {
  return {
    cwd: workspace.cwd,
    ...(workspace.gitBranch !== undefined ? { gitBranch: workspace.gitBranch } : {}),
    ...(workspace.gitHead !== undefined ? { gitHead: workspace.gitHead } : {}),
  };
}

function toProjectInstructionRequest(
  instruction: NonNullable<EvaluateToolCallInput['projectInstructions']>[number],
): ProjectInstructionRequest {
  return { path: instruction.path, text: instruction.text };
}
