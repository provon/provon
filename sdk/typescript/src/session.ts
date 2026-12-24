import type { ToolCallIdentity } from './action-hash.js';
import type { Provon } from './client.js';
import { classifyGuardEvaluation } from './enforcement.js';
import { ProvonError } from './errors.js';
import { prepareGuardRequest } from './guard-request.js';
import { guardRuntimeFor, type GuardRuntime, type ResolvedGuardOptions } from './guard-runtime.js';
import { isRecord } from './json.js';
import type {
  AgentHookSource,
  AgentInfo,
  GuardOptions,
  GuardRequest,
  GuardSessionOptions,
  GuardSessionRecord,
  GuardSessionState,
  GuardSessionStore,
  GuardVerdict,
  ProjectInstruction,
  RuntimeInfo,
  SessionRequest,
  TranscriptEntry,
  WorkspaceInfo,
} from './types.js';

const MAX_DELIVERED_IDS = 1_000;
const MAX_RETAINED_INSTRUCTIONS = 8;
const MAX_RETAINED_INSTRUCTION_CHARS = 2_000;

function emptyState(): GuardSessionState {
  return {
    schemaVersion: 1,
    cursor: null,
    deliveredIds: [],
    retainedInstructions: [],
    nextSequence: 0,
    compacted: false,
  };
}

function cloneState(state: GuardSessionState): GuardSessionState {
  return {
    schemaVersion: 1,
    cursor: state.cursor,
    deliveredIds: [...state.deliveredIds],
    retainedInstructions: [...state.retainedInstructions],
    nextSequence: state.nextSequence,
    compacted: state.compacted,
  };
}

function cloneRecord(record: GuardSessionRecord): GuardSessionRecord {
  return { revision: record.revision, state: cloneState(record.state) };
}

function storeError(message: string, cause?: unknown): ProvonError {
  return new ProvonError(message, {
    code: 'session_store_error',
    ...(cause !== undefined ? { cause } : {}),
  });
}

function parseStoredState(value: unknown): GuardSessionState {
  if (!isRecord(value)) throw storeError('Guard session store returned an invalid state.');
  const { schemaVersion, cursor, deliveredIds, retainedInstructions, nextSequence, compacted } =
    value;
  if (schemaVersion !== 1) {
    throw storeError('Guard session store returned an unsupported state schemaVersion.');
  }
  if (cursor !== null && typeof cursor !== 'string') {
    throw storeError('Guard session store returned an invalid cursor.');
  }
  if (
    !Array.isArray(deliveredIds) ||
    !deliveredIds.every((item): item is string => typeof item === 'string')
  ) {
    throw storeError('Guard session store returned invalid deliveredIds.');
  }
  if (
    !Array.isArray(retainedInstructions) ||
    !retainedInstructions.every((item): item is string => typeof item === 'string')
  ) {
    throw storeError('Guard session store returned invalid retainedInstructions.');
  }
  if (typeof nextSequence !== 'number' || !Number.isFinite(nextSequence) || nextSequence < 0) {
    throw storeError('Guard session store returned an invalid nextSequence.');
  }
  if (typeof compacted !== 'boolean') {
    throw storeError('Guard session store returned an invalid compacted flag.');
  }
  return {
    schemaVersion: 1,
    cursor,
    deliveredIds: [...deliveredIds],
    retainedInstructions: [...retainedInstructions],
    nextSequence: Math.floor(nextSequence),
    compacted,
  };
}

function boundTail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}

function normalizeInstructions(instructions: readonly string[]): string[] {
  return instructions
    .map((instruction) => instruction.trim())
    .filter((instruction) => instruction.length > 0)
    .slice(-MAX_RETAINED_INSTRUCTIONS)
    .map((instruction) => boundTail(instruction, MAX_RETAINED_INSTRUCTION_CHARS));
}

function mergeInstructions(existing: readonly string[], added: readonly string[]): string[] {
  return normalizeInstructions([...existing, ...added]);
}

function mergeIds(existing: readonly string[], added: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const id of [...existing, ...added]) {
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(id);
  }
  return merged.slice(-MAX_DELIVERED_IDS);
}

/** 默认内存会话存储：按 revision 做 compare-and-set，读写均深拷贝。 */
export class MemoryGuardSessionStore implements GuardSessionStore {
  private readonly records = new Map<string, GuardSessionRecord>();

  load(conversationId: string): GuardSessionRecord | null {
    const record = this.records.get(conversationId);
    return record ? cloneRecord(record) : null;
  }

  save(conversationId: string, state: GuardSessionState, expectedRevision: number | null): boolean {
    const current = this.records.get(conversationId);
    if (expectedRevision === null) {
      if (current !== undefined) return false;
      this.records.set(conversationId, { revision: 1, state: cloneState(state) });
      return true;
    }
    if (current === undefined || current.revision !== expectedRevision) return false;
    this.records.set(conversationId, {
      revision: expectedRevision + 1,
      state: cloneState(state),
    });
    return true;
  }
}

interface PreparedSessionTurn {
  request: GuardRequest;
  sentIds: string[];
  nextSequence: number;
  newRootTexts: string[];
  compacted: boolean;
}

interface SessionDefaults {
  source?: AgentHookSource;
  runtime?: RuntimeInfo;
  agent?: AgentInfo;
  workspace?: WorkspaceInfo;
  projectInstructions?: ProjectInstruction[];
}

/** 单个 conversation 的增量状态机；与 client 的 guard 运行时共享队列与默认存储。 */
export class GuardSession {
  private readonly runtime: GuardRuntime;
  private readonly conversationId: string;
  private readonly store: GuardSessionStore;
  private readonly defaults: SessionDefaults;

  constructor(client: Provon, options: GuardSessionOptions) {
    if (!options || typeof options !== 'object') {
      throw new ProvonError('GuardSession requires options.', { code: 'invalid_configuration' });
    }
    if (typeof options.conversationId !== 'string' || options.conversationId.trim().length === 0) {
      throw new ProvonError('GuardSession requires a non-empty conversationId.', {
        code: 'invalid_configuration',
      });
    }
    this.runtime = guardRuntimeFor(client);
    this.conversationId = options.conversationId;
    this.store = options.store ?? this.runtime.sessionStore;
    this.defaults = {
      source: options.source,
      runtime: options.runtime,
      agent: options.agent,
      workspace: options.workspace,
      projectInstructions: options.projectInstructions,
    };
  }

  async decide(request: SessionRequest, options: GuardOptions = {}): Promise<GuardVerdict> {
    const resolved = this.runtime.resolveOptions(options);
    return this.runtime.enqueue(this.conversationId, () =>
      this.decideQueued(request, options, resolved),
    );
  }

  private async decideQueued(
    request: SessionRequest,
    options: GuardOptions,
    resolved: ResolvedGuardOptions,
  ): Promise<GuardVerdict> {
    try {
      const record = await this.loadRecord();
      const state = record?.state ?? emptyState();
      const turn = this.buildTurn(request, state);
      const prepared = prepareGuardRequest(turn.request);
      const { evaluation, cursorCleared } = await this.runtime.evaluateBody(prepared.body, options);

      const nextCursor =
        evaluation.cursor !== null && evaluation.cursor.length > 0
          ? evaluation.cursor
          : cursorCleared
            ? null
            : state.cursor;
      const nextState: GuardSessionState = {
        schemaVersion: 1,
        cursor: nextCursor,
        deliveredIds: mergeIds(state.deliveredIds, turn.sentIds),
        retainedInstructions: mergeInstructions(state.retainedInstructions, turn.newRootTexts),
        nextSequence: turn.nextSequence,
        compacted: turn.compacted,
      };
      await this.saveState(nextState, record?.revision ?? null);

      const toolCall: ToolCallIdentity = prepared.toolCall;
      return await classifyGuardEvaluation(evaluation, toolCall, resolved);
    } catch (error) {
      return this.runtime.handleFailure(error, resolved.onFailure);
    }
  }

  private buildTurn(request: SessionRequest, state: GuardSessionState): PreparedSessionTurn {
    const raw = request as unknown;
    if (!isRecord(raw)) {
      throw new ProvonError('Guard request must be an object.', { code: 'invalid_request' });
    }
    const rawDelta = raw.delta;
    if (rawDelta !== undefined && !Array.isArray(rawDelta)) {
      throw new ProvonError('delta must be an array.', { code: 'invalid_request' });
    }

    const delivered = new Set(state.deliveredIds);
    const wireDelta: TranscriptEntry[] = [];
    const sentIds: string[] = [];
    const newRootTexts: string[] = [];
    let sequence = state.nextSequence;

    for (const rawEntry of (rawDelta ?? []) as unknown[]) {
      if (!isRecord(rawEntry)) {
        throw new ProvonError('delta entries must be objects.', { code: 'invalid_request' });
      }
      const providedId = rawEntry.id;
      if (providedId !== undefined && typeof providedId !== 'string') {
        throw new ProvonError('delta entry id must be a string.', { code: 'invalid_request' });
      }
      let id: string;
      if (typeof providedId === 'string' && providedId.length > 0) {
        if (delivered.has(providedId)) continue;
        id = providedId;
      } else {
        while (delivered.has(`sdk:${sequence}`)) sequence += 1;
        id = `sdk:${sequence}`;
        sequence += 1;
      }
      const entry = { ...rawEntry, id } as unknown as TranscriptEntry;
      wireDelta.push(entry);
      sentIds.push(id);
      delivered.add(id);
      if (entry.kind === 'user' && entry.source === 'root_user' && typeof entry.text === 'string') {
        const text = boundTail(entry.text.trim(), MAX_RETAINED_INSTRUCTION_CHARS);
        if (text.length > 0) newRootTexts.push(text);
      }
    }

    const compacted = raw.isCompacted === true || state.compacted;
    const guardRequest: GuardRequest = {
      conversationId: this.conversationId,
      toolCall: raw.toolCall as GuardRequest['toolCall'],
      delta: wireDelta,
      retainedUserInstructions: normalizeInstructions(state.retainedInstructions),
      isCompacted: compacted,
      ...(state.cursor !== null && state.cursor.length > 0 ? { cursor: state.cursor } : {}),
    };

    const source = raw.source !== undefined ? raw.source : this.defaults.source;
    if (source !== undefined) guardRequest.source = source as AgentHookSource;
    const runtime = raw.runtime !== undefined ? raw.runtime : this.defaults.runtime;
    if (runtime !== undefined) guardRequest.runtime = runtime as RuntimeInfo;
    const agent = raw.agent !== undefined ? raw.agent : this.defaults.agent;
    if (agent !== undefined) guardRequest.agent = agent as AgentInfo;
    const workspace = raw.workspace !== undefined ? raw.workspace : this.defaults.workspace;
    if (workspace !== undefined) guardRequest.workspace = workspace as WorkspaceInfo;
    const projectInstructions =
      raw.projectInstructions !== undefined
        ? raw.projectInstructions
        : this.defaults.projectInstructions;
    if (projectInstructions !== undefined) {
      guardRequest.projectInstructions = projectInstructions as ProjectInstruction[];
    }

    return {
      request: guardRequest,
      sentIds,
      nextSequence: sequence,
      newRootTexts,
      compacted,
    };
  }

  private async loadRecord(): Promise<GuardSessionRecord | null> {
    let loaded: GuardSessionRecord | null;
    try {
      loaded = await this.store.load(this.conversationId);
    } catch (error) {
      throw storeError('Failed to load guard session state.', error);
    }
    if (loaded === null) return null;
    if (!isRecord(loaded)) {
      throw storeError('Guard session store returned an invalid record.');
    }
    const revision = loaded.revision;
    if (typeof revision !== 'number' || !Number.isFinite(revision) || revision < 0) {
      throw storeError('Guard session store returned an invalid revision.');
    }
    return { revision, state: parseStoredState(loaded.state) };
  }

  private async saveState(
    state: GuardSessionState,
    expectedRevision: number | null,
  ): Promise<void> {
    let saved: boolean;
    try {
      saved = await this.store.save(this.conversationId, cloneState(state), expectedRevision);
    } catch (error) {
      throw storeError('Failed to save guard session state.', error);
    }
    if (typeof saved !== 'boolean') {
      throw storeError('Guard session store returned an invalid save result.');
    }
    if (!saved) {
      throw new ProvonError('Guard session state changed concurrently.', {
        code: 'session_conflict',
      });
    }
  }
}
