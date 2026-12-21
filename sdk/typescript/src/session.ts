import type { Provon } from './client.js';
import { buildPendingToolCallRequest, toTranscriptEntry } from './envelope.js';
import { classifyEvaluation, failureEnforcement, isCursorRejection } from './enforcement.js';
import type {
  AgentHookSource,
  AgentInfo,
  CallOptions,
  EnforceOptions,
  EnforcementResult,
  EvaluateResult,
  GuardrailEvaluationRequest,
  GuardSessionOptions,
  GuardSessionState,
  GuardSessionStore,
  GuardSessionToolCallInput,
  ProjectInstruction,
  RuntimePosture,
  SessionTranscriptEntry,
  TranscriptEntryRequest,
  WorkspaceInfo,
} from './types.js';

const MAX_DELIVERED_IDS = 1_000;
const MAX_RETAINED_INSTRUCTIONS = 8;
const MAX_RETAINED_INSTRUCTION_CHARS = 2_000;

/** Default in-process session store; inject a persistent store for restarts. */
export class InMemoryGuardSessionStore implements GuardSessionStore {
  private readonly states = new Map<string, GuardSessionState>();

  load(conversationId: string): GuardSessionState | null {
    const state = this.states.get(conversationId);
    return state ? cloneState(state) : null;
  }

  save(conversationId: string, state: GuardSessionState): void {
    this.states.set(conversationId, cloneState(state));
  }
}

/**
 * Conversation-scoped guard runtime. It owns the durable cursor, delivered
 * entry ids, retained root instructions and compaction flag that agent hooks
 * otherwise keep in their session checkpoint file.
 */
export class GuardSession {
  private readonly client: Provon;
  private readonly conversationId: string;
  private readonly source: AgentHookSource | undefined;
  private readonly store: GuardSessionStore;
  private readonly runtime: RuntimePosture | undefined;
  private readonly agent: AgentInfo | undefined;
  private readonly workspace: WorkspaceInfo | undefined;
  private readonly projectInstructions: ProjectInstruction[] | undefined;
  private pending: Promise<void> = Promise.resolve();

  constructor(client: Provon, options: GuardSessionOptions) {
    this.client = client;
    this.conversationId = options.conversationId;
    this.source = options.source;
    this.store = options.store ?? new InMemoryGuardSessionStore();
    this.runtime = options.runtime;
    this.agent = options.agent;
    this.workspace = options.workspace;
    this.projectInstructions = options.projectInstructions;
  }

  /**
   * Evaluates one tool call within this conversation session. Concurrent calls
   * on the same session are queued so each request sees the previous cursor
   * and delivered ids.
   */
  evaluateToolCall(
    input: GuardSessionToolCallInput,
    options: CallOptions = {},
  ): Promise<EvaluateResult> {
    const run = this.pending.then(
      () => this.evaluateToolCallNow(input, options),
      () => this.evaluateToolCallNow(input, options),
    );
    this.pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async evaluateToolCallNow(
    input: GuardSessionToolCallInput,
    options: CallOptions,
  ): Promise<EvaluateResult> {
    const state = cloneState((await this.store.load(this.conversationId)) ?? emptyState());
    const delivered = new Set(state.deliveredIds);
    let sequence = state.nextSequence;
    const wireDelta: TranscriptEntryRequest[] = [];
    const sentIds: string[] = [];
    const newRootTexts: string[] = [];

    for (const raw of input.delta ?? []) {
      const wire = toWireEntry(raw);
      const existingId = typeof wire.id === 'string' && wire.id.length > 0 ? wire.id : undefined;
      if (existingId && delivered.has(existingId)) continue;
      const id = existingId ?? nextGeneratedId(sequence++, delivered);
      const entry = { ...wire, id } as TranscriptEntryRequest;
      delivered.add(id);
      wireDelta.push(entry);
      sentIds.push(id);
      if (entry.kind === 'user' && entry.source === 'root_user') {
        const text = boundTail(entry.text.trim(), MAX_RETAINED_INSTRUCTION_CHARS);
        if (text) newRootTexts.push(text);
      }
    }

    const compacted = input.isCompacted === true || state.compacted;
    const retainedUserInstructions = state.rootInstructions.slice(-MAX_RETAINED_INSTRUCTIONS);
    const runtime = input.runtime ?? this.runtime;
    const agent = input.agent ?? this.agent;
    const workspace = input.workspace ?? this.workspace;
    const projectInstructions = input.projectInstructions ?? this.projectInstructions;
    const request: GuardrailEvaluationRequest = {
      conversationId: this.conversationId,
      ...(state.cursor ? { cursor: state.cursor } : {}),
      ...((input.source ?? this.source) ? { source: input.source ?? this.source } : {}),
      delta: wireDelta,
      retainedUserInstructions,
      isCompacted: compacted,
      toolCall: buildPendingToolCallRequest(input),
      ...(runtime ? { runtime } : {}),
      ...(agent ? { agent } : {}),
      ...(workspace ? { workspace } : {}),
      ...(projectInstructions ? { projectInstructions } : {}),
    };

    let baseState = state;
    let result: EvaluateResult;
    try {
      result = await this.client.evaluate(request, options);
    } catch (error) {
      if (request.cursor !== undefined && isCursorRejection(error)) {
        baseState = withoutCursor(state);
        await this.persist(baseState);
        const { cursor: _cursor, ...withoutCursorRequest } = request;
        result = await this.client.evaluate(withoutCursorRequest, options);
      } else {
        throw error;
      }
    }

    await this.persist({
      ...(result.cursor
        ? { cursor: result.cursor }
        : baseState.cursor
          ? { cursor: baseState.cursor }
          : {}),
      deliveredIds: mergeIds(baseState.deliveredIds, sentIds),
      rootInstructions: [...baseState.rootInstructions, ...newRootTexts].slice(
        -MAX_RETAINED_INSTRUCTIONS,
      ),
      nextSequence: sequence,
      compacted,
    });
    return result;
  }

  async enforceToolCall(
    input: GuardSessionToolCallInput,
    options: EnforceOptions = {},
  ): Promise<EnforcementResult> {
    try {
      const result = await this.evaluateToolCall(input, options);
      return await classifyEvaluation(result, buildPendingToolCallRequest(input), {
        failMode: this.client.failMode,
        ...(options.onAsk !== undefined ? { onAsk: options.onAsk } : {}),
      });
    } catch (error) {
      return failureEnforcement(error, this.client.failMode);
    }
  }

  private async persist(state: GuardSessionState): Promise<void> {
    try {
      await this.store.save(this.conversationId, state);
    } catch {
      // Persistence is an optimization: the bounded window and stable entry
      // ids replay safely, so a store failure must not block the decision.
    }
  }
}

function emptyState(): GuardSessionState {
  return {
    deliveredIds: [],
    rootInstructions: [],
    nextSequence: 0,
    compacted: false,
  };
}

function cloneState(state: GuardSessionState): GuardSessionState {
  return {
    ...(state.cursor ? { cursor: state.cursor } : {}),
    deliveredIds: [...state.deliveredIds],
    rootInstructions: [...state.rootInstructions],
    nextSequence: state.nextSequence,
    compacted: state.compacted,
  };
}

function withoutCursor(state: GuardSessionState): GuardSessionState {
  const { cursor: _cursor, ...rest } = state;
  return cloneState(rest as GuardSessionState);
}

function toWireEntry(entry: SessionTranscriptEntry): TranscriptEntryRequest {
  return 'kind' in entry ? { ...entry } : toTranscriptEntry(entry);
}

function nextGeneratedId(sequence: number, seen: Set<string>): string {
  let candidate = sequence;
  while (seen.has(`sdk:${candidate}`)) candidate += 1;
  return `sdk:${candidate}`;
}

function mergeIds(existing: string[], added: string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const id of [...existing, ...added]) {
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(id);
  }
  return merged.slice(-MAX_DELIVERED_IDS);
}

function boundTail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}
