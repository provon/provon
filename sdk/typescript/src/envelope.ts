import type {
  AgentInfo,
  ConversationMessage,
  EvaluateToolCallInput,
  GuardrailEvaluationRequest,
  ProjectInstructionRequest,
  RuntimeRequest,
  TranscriptEntryRequest,
  WorkspaceRequest,
} from './types.js';

/**
 * Maps the friendly camelCase call input onto the canonical evaluation
 * envelope enforced by the unified evaluation endpoint parser.
 *
 * This function is pure and exported so host adapters and tests can inspect
 * the exact wire payload without performing a request.
 */
export function buildGuardrailEvaluationRequest(
  input: EvaluateToolCallInput,
): GuardrailEvaluationRequest {
  const request: GuardrailEvaluationRequest = {
    stage: 'tool_call_pre',
    toolCall: {
      kind: input.kind ?? 'native_tool',
      name: input.name,
      ...(input.callId !== undefined ? { callId: input.callId } : {}),
      ...(input.arguments !== undefined ? { arguments: input.arguments } : {}),
      ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
      ...(input.justification !== undefined ? { justification: input.justification } : {}),
    },
  };

  if (input.source !== undefined) request.source = input.source;
  if (input.sessionId !== undefined) request.sessionId = input.sessionId;

  const conversation = buildConversation(input);
  if (conversation !== undefined) request.conversation = conversation;

  if (input.runtime !== undefined) request.runtime = toRuntimeRequest(input.runtime);
  if (input.agent !== undefined) request.agent = toAgentRequest(input.agent);
  if (input.workspace !== undefined) request.workspace = toWorkspaceRequest(input.workspace);
  if (input.projectInstructions !== undefined) {
    request.projectInstructions = input.projectInstructions.map(toProjectInstructionRequest);
  }

  return request;
}

function buildConversation(
  input: EvaluateToolCallInput,
): GuardrailEvaluationRequest['conversation'] {
  if (
    input.transcript === undefined &&
    input.retainedUserInstructions === undefined &&
    input.isCompacted === undefined
  ) {
    return undefined;
  }

  return {
    ...(input.transcript !== undefined
      ? { transcript: input.transcript.map(toTranscriptEntry) }
      : {}),
    ...(input.retainedUserInstructions !== undefined
      ? { retainedUserInstructions: input.retainedUserInstructions }
      : {}),
    ...(input.isCompacted !== undefined ? { isCompacted: input.isCompacted } : {}),
  };
}

/**
 * The friendly transcript only distinguishes user and assistant turns. Direct
 * user messages are the authoritative authorization evidence, so they are
 * tagged `root_user`. Parent-agent or automation messages should be sent
 * through the raw {@link GuardrailEvaluationRequest} escape hatch.
 */
export function toTranscriptEntry(message: ConversationMessage): TranscriptEntryRequest {
  if (message.role === 'user') {
    return { kind: 'user', source: 'root_user', text: message.content };
  }
  return { kind: 'assistant', text: message.content };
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
