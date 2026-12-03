export type ConversationTrajectoryEventKind = 'span' | 'input_message' | 'output_message' | 'event';

export type ConversationTrajectoryEventStatus = 'ok' | 'error' | 'unknown';

export type ConversationTrajectorySourceKind = 'span' | 'message' | 'log' | 'derived';

export interface ConversationTrajectorySourceRef {
  kind: ConversationTrajectorySourceKind;
  traceId: string | null;
  spanId: string | null;
  parentSpanId: string | null;
}

export type ConversationMessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ConversationGenAiRequest {
  choiceCount: number | null;
  model: string | null;
  seed: number | null;
  stream: boolean | null;
  frequencyPenalty: number | null;
  maxTokens: number | null;
  presencePenalty: number | null;
  stopSequences: string[] | null;
  temperature: number | null;
  topK: number | null;
  topP: number | null;
  encodingFormats: string[] | null;
}

export interface ConversationGenAiResponse {
  finishReasons: string[] | null;
  id: string | null;
  model: string | null;
  timeToFirstChunk: number | null;
}

export interface ConversationGenAiUsage {
  cacheCreationInputTokens: number | null;
  cacheReadInputTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningOutputTokens: number | null;
}

export interface ConversationGenAiServer {
  address: string | null;
  port: number | null;
}

export interface ConversationGenAiEmbeddings {
  dimensionCount: number | null;
}

export interface ConversationGenAiRetrieval {
  dataSourceId: string | null;
  documents: unknown | null;
  queryText: string | null;
}

export interface ConversationGenAiTool {
  name: string | null;
  callId: string | null;
  description: string | null;
  type: string | null;
  callArguments: unknown | null;
  callResult: unknown | null;
}

export interface ConversationGenAiContent {
  inputMessages: unknown | null;
  outputMessages: unknown | null;
  systemInstructions: unknown | null;
  toolDefinitions: unknown | null;
}

export interface ConversationGenAiAgent {
  id: string | null;
  name: string | null;
  version: string | null;
  description: string | null;
}

export interface ConversationGenAiWorkflow {
  name: string | null;
}

export interface ConversationGenAiSemantics {
  spanType:
    | 'inference'
    | 'embeddings'
    | 'retrieval'
    | 'execute_tool'
    | 'create_agent'
    | 'invoke_agent'
    | 'invoke_workflow'
    | null;
  operationName: string | null;
  providerName: string | null;
  errorType: string | null;
  conversationId: string | null;
  outputType: string | null;
  request: ConversationGenAiRequest;
  response: ConversationGenAiResponse;
  usage: ConversationGenAiUsage;
  server: ConversationGenAiServer;
  embeddings: ConversationGenAiEmbeddings;
  retrieval: ConversationGenAiRetrieval;
  tool: ConversationGenAiTool;
  content: ConversationGenAiContent;
  agent: ConversationGenAiAgent;
  workflow: ConversationGenAiWorkflow;
}

export interface ConversationMcpSemantics {
  methodName: string | null;
  protocolVersion: string | null;
  sessionId: string | null;
  resourceUri: string | null;
  jsonRpcRequestId: string | null;
  rpcResponseStatusCode: string | null;
  transport: string | null;
}

export interface ConversationContentBlock {
  type: string;
  content: unknown;
  name?: string | null;
  id?: string | null;
}

export interface ConversationTrajectoryEvent {
  id: string;
  parentId: string | null;
  sequence: number;
  kind: ConversationTrajectoryEventKind;
  status: ConversationTrajectoryEventStatus;
  title: string;
  source: ConversationTrajectorySourceRef;
  time: {
    startMs: number | null;
    endMs: number | null;
  };
  genAi: ConversationGenAiSemantics;
  mcp: ConversationMcpSemantics | null;
  content: {
    role: ConversationMessageRole | null;
    text: string | null;
    blocks: ConversationContentBlock[];
  };
  metadata: Record<string, unknown>;
}

export interface ConversationGoalEvidence {
  text: string;
  eventIds: string[];
}

/**
 * The explicit completion mode the runtime protocol declares for a run: what
 * artifact closes the conversation.
 *
 * - `final-message`      — the run MUST close with a final assistant prose answer.
 *                          The structured span status alone does not complete it.
 * - `structured-terminal`— the run closes via a structured machine-readable
 *                          terminal signal (the conversation root span's OK/ERROR
 *                          status, or a formal terminal event). A trailing prose
 *                          answer is NOT required.
 * - `either`             — a final message OR a structured terminal signal each
 *                          close the run.
 * - `unknown`            — no completion protocol is observable (coverage gap, no
 *                          authoritative root boundary, or an adapter that never
 *                          declared one). Downstream detectors MUST abstain and
 *                          MUST NOT treat a missing final answer as a defect.
 *
 * This is a fact-layer projection: it declares *how the run is meant to close*,
 * never a judgement that an answer was missing. `unknown` is the safe default and
 * must not be upgraded by the diagnostics layer.
 */
export type ConversationCompletionMode =
  | 'final-message'
  | 'structured-terminal'
  | 'either'
  | 'unknown';

export interface ConversationTerminalEvidence {
  state: 'completed' | 'failed' | 'no_terminal_answer' | 'unknown';
  /**
   * The explicit completion mode this run's protocol declares. Absent means
   * the fact layer could not observe a completion protocol — equivalent to
   * `unknown` and a mandatory abstention. See {@link ConversationCompletionMode}.
   */
  completionMode?: ConversationCompletionMode;
  /**
   * Whether an authoritative run boundary was observed with complete coverage:
   * the sampled tree carries the conversation ROOT span (parentId === null) and
   * there is no sampling gap. This is the fact layer's proof that the run, rather
   * than a truncated or partially-sampled trace, actually ended. A final-required
   * contract can only be judged `confirmed absent` once this is true.
   */
  authoritativeRunEnded?: boolean;
  finalAnswer: {
    text: string;
    eventId: string;
  } | null;
}

export type ConversationFeedbackVerdict = 'incorrect' | 'correct';

/**
 * Explicit end-user feedback projected from `gen_ai.evaluation.*` span
 * attributes. It is evidence about one response and does not change the
 * conversation terminal state.
 */
export interface ConversationFeedbackEvidence {
  id: string;
  verdict: ConversationFeedbackVerdict;
  targetResponseId: string | null;
  comment: string | null;
  sequence: number;
  source: ConversationTrajectorySourceRef;
  time: {
    startMs: number | null;
    endMs: number | null;
  };
}

export interface ConversationTrajectoryCoverage {
  sampledEventCount: number;
  totalEventCount: number;
  omittedEventCount: number;
  omittedSegments: Array<{ startSequence: number; endSequence: number; eventCount: number }>;
  risk: {
    omittedFinalAnswer: boolean;
    omittedError: boolean;
    omittedToolResult: boolean;
    omittedHandoff: boolean;
    omittedMutation: boolean;
    omittedVerification: boolean;
  };
}

export interface ConversationTrajectoryTotals {
  traceCount: number;
  totalCostUsd: number;
  inputTokens: number;
  outputTokens: number;
}

export interface ConversationTrajectoryEvidence {
  version: 'conversation-trajectory-v2';
  conversationId: string;
  traceIds: string[];
  rootEventIds: string[];
  startedAt: number;
  finishedAt: number | null;
  events: ConversationTrajectoryEvent[];
  goal: ConversationGoalEvidence | null;
  terminal: ConversationTerminalEvidence;
  feedback: ConversationFeedbackEvidence[];
  coverage: ConversationTrajectoryCoverage;
  totals: ConversationTrajectoryTotals;
  metadata: Record<string, unknown>;
}

export function emptyConversationGenAiSemantics(): ConversationGenAiSemantics {
  return {
    spanType: null,
    operationName: null,
    providerName: null,
    errorType: null,
    conversationId: null,
    outputType: null,
    request: {
      choiceCount: null,
      model: null,
      seed: null,
      stream: null,
      frequencyPenalty: null,
      maxTokens: null,
      presencePenalty: null,
      stopSequences: null,
      temperature: null,
      topK: null,
      topP: null,
      encodingFormats: null,
    },
    response: {
      finishReasons: null,
      id: null,
      model: null,
      timeToFirstChunk: null,
    },
    usage: {
      cacheCreationInputTokens: null,
      cacheReadInputTokens: null,
      inputTokens: null,
      outputTokens: null,
      reasoningOutputTokens: null,
    },
    server: {
      address: null,
      port: null,
    },
    embeddings: {
      dimensionCount: null,
    },
    retrieval: {
      dataSourceId: null,
      documents: null,
      queryText: null,
    },
    tool: {
      name: null,
      callId: null,
      description: null,
      type: null,
      callArguments: null,
      callResult: null,
    },
    content: {
      inputMessages: null,
      outputMessages: null,
      systemInstructions: null,
      toolDefinitions: null,
    },
    agent: {
      id: null,
      name: null,
      version: null,
      description: null,
    },
    workflow: {
      name: null,
    },
  };
}
