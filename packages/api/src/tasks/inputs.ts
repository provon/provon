import {
  AGENT_TASK_CLAIM_WAIT_MAX_MS,
  MAX_AGENT_TASK_ANSWER_LENGTH,
  MAX_AGENT_TASK_COMMENT_LENGTH,
  MAX_AGENT_TASK_CONTEXT_REFS,
  MAX_AGENT_TASK_PROMPT_LENGTH,
  MAX_AGENT_TASK_QUESTION_LENGTH,
  isAgentTaskMessageKind,
  isAgentTaskStatusGroup,
  normalizeAgentTaskContextRefs,
  normalizeTaskSourceFolders,
  type AgentTaskContextRef,
  type AgentTaskMessageKind,
  type AgentTaskStatusGroup,
  type TaskRunnerCapabilities,
  type TaskRunnerModelOption,
  type TaskSourceFolder,
} from '@provon/tasks/tasks';
import {
  TASK_EVENT_ACTIONS,
  TASK_EVENT_ACTOR_KINDS,
  TASK_WATCH_KINDS,
  TASK_WATCH_PROVIDERS,
  normalizeGitHubRepository,
  type TaskEventAction,
  type TaskEventActorKind,
  type TaskWatchKind,
  type TaskWatchProvider,
} from '@provon/tasks/task-watch';
import { badRequestResponse } from '../http/hono/responses.js';
import { isRecord, optionalString, stringArrayField } from '../http/request/payload.js';

export interface RegisterRunnerBody {
  deviceId: string;
  deviceName: string;
  agent: string;
  agentVersion: string | null;
  capabilities: TaskRunnerCapabilities;
}

export interface CreateAgentTaskBody {
  runnerId: string;
  prompt: string;
  model: string | null;
  reasoningEffort: string | null;
  contextRefs: AgentTaskContextRef[];
}

export interface SetTaskSourceFoldersBody {
  deviceId: string;
  folders: TaskSourceFolder[];
}

export interface ClaimRunsBody {
  maxRuns: number;
  waitMs: number;
  sinceWakeSeq: number | null;
  heldRunIds: string[] | null;
}

export interface IncomingAgentTaskMessage {
  seq: number;
  kind: AgentTaskMessageKind;
  payload: Record<string, unknown>;
}

export interface CreateTaskWatchBody {
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
}

export interface IncomingTaskWatchEvent {
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
  action: TaskEventAction;
  headSha: string | null;
  draft: boolean | null;
  actor: string | null;
  actorKind: TaskEventActorKind;
  reviewBot: boolean;
  detail: string | null;
  occurredAt: number | null;
}

const MAX_DEVICE_ID_LENGTH = 128;
const MAX_PULL_REQUEST_NUMBER = 10_000_000;
const MAX_HEAD_SHA_LENGTH = 64;
const MAX_ACTOR_LENGTH = 200;
const MAX_EVENT_DETAIL_LENGTH = 2_000;

const MAX_MODELS = 64;
const MAX_MODEL_ID_LENGTH = 200;
const MAX_REASONING_EFFORTS = 16;
const MAX_CLAIM_RUNS = 16;
const MAX_HELD_RUN_IDS = 256;
const MAX_MESSAGES_PER_REPORT = 256;
const MAX_FAILURE_REASON_LENGTH = 64;
const MAX_ERROR_MESSAGE_LENGTH = 4_000;
const MAX_RESULT_BYTES = 512 * 1024;

export function parseRegisterRunnerBody(
  body: Record<string, unknown>,
): RegisterRunnerBody | Response {
  const deviceId = optionalString(body['device_id']);
  if (!deviceId) return badRequestResponse('device_id is required.', 'FIELD_REQUIRED');
  const deviceName = optionalString(body['device_name']);
  if (!deviceName) return badRequestResponse('device_name is required.', 'FIELD_REQUIRED');
  const agent = optionalString(body['agent']);
  if (!agent) return badRequestResponse('agent is required.', 'FIELD_REQUIRED');
  return {
    deviceId,
    deviceName,
    agent,
    agentVersion: optionalString(body['agent_version']),
    capabilities: parseCapabilities(body['capabilities']),
  };
}

function parseCapabilities(value: unknown): TaskRunnerCapabilities {
  if (!isRecord(value) || !Array.isArray(value['models'])) return { models: [] };
  const models: TaskRunnerModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of value['models']) {
    if (models.length >= MAX_MODELS) break;
    if (!isRecord(entry)) continue;
    const id = optionalString(entry['id']);
    if (!id || id.length > MAX_MODEL_ID_LENGTH || seen.has(id)) continue;
    seen.add(id);
    const label = optionalString(entry['label']) ?? id;
    const efforts = stringArrayField(entry['reasoning_efforts']).slice(0, MAX_REASONING_EFFORTS);
    models.push({ id, label, reasoning_efforts: efforts });
  }
  return { models };
}

export function parseCreateAgentTaskBody(
  body: Record<string, unknown>,
): CreateAgentTaskBody | Response {
  const runnerId = optionalString(body['runner_id']);
  if (!runnerId) return badRequestResponse('runner_id is required.', 'FIELD_REQUIRED');
  const prompt = optionalString(body['prompt']);
  if (!prompt) return badRequestResponse('prompt is required.', 'FIELD_REQUIRED');
  if (prompt.length > MAX_AGENT_TASK_PROMPT_LENGTH) {
    return badRequestResponse(
      `prompt must be at most ${MAX_AGENT_TASK_PROMPT_LENGTH} characters.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  const contextRefs = normalizeAgentTaskContextRefs(body['context_refs']);
  if (
    Array.isArray(body['context_refs']) &&
    body['context_refs'].length > MAX_AGENT_TASK_CONTEXT_REFS
  ) {
    return badRequestResponse(
      `context_refs must contain at most ${MAX_AGENT_TASK_CONTEXT_REFS} entries.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return {
    runnerId,
    prompt,
    model: optionalString(body['model']),
    reasoningEffort: optionalString(body['reasoning_effort']),
    contextRefs,
  };
}

export function parseTaskSourceFoldersBody(
  body: Record<string, unknown>,
): SetTaskSourceFoldersBody | Response {
  const deviceId = optionalString(body['device_id']);
  if (!deviceId) return badRequestResponse('device_id is required.', 'FIELD_REQUIRED');
  if (deviceId.length > MAX_DEVICE_ID_LENGTH) {
    return badRequestResponse('device_id is too long.', 'FIELD_OUT_OF_RANGE');
  }
  const folders = normalizeTaskSourceFolders(body['folders']);
  if (!folders) {
    return badRequestResponse(
      'Provide one to eight distinct folder paths, with at most one marked primary.',
      'INVALID_FIELD',
    );
  }
  return { deviceId, folders };
}

export function parseClaimRunsBody(body: Record<string, unknown>): ClaimRunsBody | Response {
  const maxRuns = parseOptionalInteger(body['max_runs'], 'max_runs', 0, MAX_CLAIM_RUNS, 1);
  if (maxRuns instanceof Response) return maxRuns;
  const waitMs = parseOptionalInteger(
    body['wait_ms'],
    'wait_ms',
    0,
    AGENT_TASK_CLAIM_WAIT_MAX_MS,
    0,
  );
  if (waitMs instanceof Response) return waitMs;
  const sinceWakeSeq = parseOptionalInteger(
    body['since_wake_seq'],
    'since_wake_seq',
    0,
    Number.MAX_SAFE_INTEGER,
    null,
  );
  if (sinceWakeSeq instanceof Response) return sinceWakeSeq;
  const heldRunIds = parseHeldRunIds(body['held_run_ids']);
  if (heldRunIds instanceof Response) return heldRunIds;
  return { maxRuns, waitMs, sinceWakeSeq, heldRunIds };
}

function parseOptionalInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number,
): number | Response;
function parseOptionalInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: null,
): number | null | Response;
function parseOptionalInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
  fallback: number | null,
): number | null | Response {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return badRequestResponse(
      `${field} must be an integer between ${min} and ${max}.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return value;
}

function parseHeldRunIds(value: unknown): string[] | null | Response {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) {
    return badRequestResponse('held_run_ids must be an array of run ids.', 'INVALID_FIELD');
  }
  if (value.length > MAX_HELD_RUN_IDS) {
    return badRequestResponse(
      `held_run_ids must contain at most ${MAX_HELD_RUN_IDS} entries.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
}

export function parseReportMessagesBody(
  body: Record<string, unknown>,
): IncomingAgentTaskMessage[] | Response {
  const raw = body['messages'];
  if (!Array.isArray(raw) || raw.length === 0) {
    return badRequestResponse('messages must be a non-empty array.', 'FIELD_REQUIRED');
  }
  if (raw.length > MAX_MESSAGES_PER_REPORT) {
    return badRequestResponse(
      `messages must contain at most ${MAX_MESSAGES_PER_REPORT} entries.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  const messages: IncomingAgentTaskMessage[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      return badRequestResponse('Each message must be an object.', 'INVALID_FIELD');
    }
    const seq = entry['seq'];
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) {
      return badRequestResponse('Each message needs a positive integer seq.', 'INVALID_FIELD');
    }
    const kind = entry['kind'];
    if (!isAgentTaskMessageKind(kind)) {
      return badRequestResponse('Each message needs a valid kind.', 'INVALID_FIELD');
    }
    const payload = entry['payload'];
    if (payload !== undefined && payload !== null && !isRecord(payload)) {
      return badRequestResponse('Message payload must be an object.', 'INVALID_FIELD');
    }
    messages.push({ seq, kind, payload: isRecord(payload) ? payload : {} });
  }
  return messages;
}

export function parseCompleteRunBody(
  body: Record<string, unknown>,
): Record<string, unknown> | Response {
  const result = body['result'];
  if (result === undefined || result === null) return {};
  if (!isRecord(result)) {
    return badRequestResponse('result must be an object.', 'INVALID_FIELD');
  }
  if (JSON.stringify(result).length > MAX_RESULT_BYTES) {
    return badRequestResponse('result is too large.', 'FIELD_OUT_OF_RANGE');
  }
  return result;
}

export function parseFailRunBody(
  body: Record<string, unknown>,
): { failureReason: string; errorMessage: string; checkpoint: Record<string, unknown> } | Response {
  const reason = optionalString(body['failure_reason']) ?? 'agent_error';
  if (reason.length > MAX_FAILURE_REASON_LENGTH) {
    return badRequestResponse('failure_reason is too long.', 'FIELD_OUT_OF_RANGE');
  }
  const message = optionalString(body['error']) ?? optionalString(body['error_message']) ?? '';
  const checkpoint = parseCompleteRunBody(body);
  if (checkpoint instanceof Response) return checkpoint;
  return {
    failureReason: reason,
    errorMessage: message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
    checkpoint,
  };
}

export function parseAskQuestionBody(
  body: Record<string, unknown>,
): { text: string; result: Record<string, unknown> } | Response {
  const text = optionalString(body['text']);
  if (!text) return badRequestResponse('text is required.', 'FIELD_REQUIRED');
  if (text.length > MAX_AGENT_TASK_QUESTION_LENGTH) {
    return badRequestResponse(
      `text must be at most ${MAX_AGENT_TASK_QUESTION_LENGTH} characters.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  const result = parseCompleteRunBody(body);
  if (result instanceof Response) return result;
  return { text, result };
}

export function parseTaskListQuery(
  url: URL,
): { status: AgentTaskStatusGroup | null; limit: number } | Response {
  const statusParam = optionalString(url.searchParams.get('status') ?? undefined);
  let status: AgentTaskStatusGroup | null = null;
  if (statusParam) {
    if (!isAgentTaskStatusGroup(statusParam)) {
      return badRequestResponse('status is not a valid task status group.', 'INVALID_FIELD');
    }
    status = statusParam;
  }
  const limitParam = url.searchParams.get('limit');
  if (!limitParam) return { status, limit: 50 };
  const limit = Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return badRequestResponse('limit must be an integer between 1 and 100.', 'FIELD_OUT_OF_RANGE');
  }
  return { status, limit };
}

export function parseMessagesQuery(
  url: URL,
): { runId: string | null; afterSeq: number; limit: number } | Response {
  const runId = optionalString(url.searchParams.get('run_id') ?? undefined) ?? null;
  const afterSeqParam = url.searchParams.get('after_seq');
  let afterSeq = 0;
  if (afterSeqParam) {
    const parsed = Number(afterSeqParam);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return badRequestResponse('after_seq must be a non-negative integer.', 'FIELD_OUT_OF_RANGE');
    }
    afterSeq = parsed;
  }
  const limitParam = url.searchParams.get('limit');
  if (!limitParam) return { runId, afterSeq, limit: 500 };
  const limit = Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2_000) {
    return badRequestResponse('limit must be an integer between 1 and 2000.', 'FIELD_OUT_OF_RANGE');
  }
  return { runId, afterSeq, limit };
}

function parseBoundedText(
  value: unknown,
  field: string,
  max: number,
  options: { required: boolean },
): string | null | Response {
  if (value === undefined || value === null) {
    return options.required ? badRequestResponse(`${field} is required.`, 'FIELD_REQUIRED') : null;
  }
  if (typeof value !== 'string') {
    return badRequestResponse(`${field} must be a string.`, 'INVALID_FIELD');
  }
  const text = value.trim();
  if (!text) {
    return options.required ? badRequestResponse(`${field} is required.`, 'FIELD_REQUIRED') : null;
  }
  if (text.length > max) {
    return badRequestResponse(`${field} must be at most ${max} characters.`, 'FIELD_OUT_OF_RANGE');
  }
  return text;
}

export function parseCommentBody(body: Record<string, unknown>): { body: string } | Response {
  const text = parseBoundedText(body['body'], 'body', MAX_AGENT_TASK_COMMENT_LENGTH, {
    required: true,
  });
  if (text instanceof Response || text === null)
    return text ?? badRequestResponse('body is required.', 'FIELD_REQUIRED');
  return { body: text };
}

export function parseAcceptTaskBody(
  body: Record<string, unknown>,
): { comment: string | null } | Response {
  const comment = parseBoundedText(body['comment'], 'comment', MAX_AGENT_TASK_COMMENT_LENGTH, {
    required: false,
  });
  if (comment instanceof Response) return comment;
  return { comment };
}

export function parseRequestChangesBody(
  body: Record<string, unknown>,
): { feedback: string } | Response {
  const feedback = parseBoundedText(body['feedback'], 'feedback', MAX_AGENT_TASK_COMMENT_LENGTH, {
    required: true,
  });
  if (feedback instanceof Response || feedback === null) {
    return feedback ?? badRequestResponse('feedback is required.', 'FIELD_REQUIRED');
  }
  return { feedback };
}

export function parseContinueTaskBody(
  body: Record<string, unknown>,
): { note: string | null } | Response {
  const note = parseBoundedText(body['note'], 'note', MAX_AGENT_TASK_COMMENT_LENGTH, {
    required: false,
  });
  if (note instanceof Response) return note;
  return { note };
}

export function parseAnswerQuestionBody(
  body: Record<string, unknown>,
): { answer: string } | Response {
  const answer = parseBoundedText(body['answer'], 'answer', MAX_AGENT_TASK_ANSWER_LENGTH, {
    required: true,
  });
  if (answer instanceof Response || answer === null) {
    return answer ?? badRequestResponse('answer is required.', 'FIELD_REQUIRED');
  }
  return { answer };
}

function parsePullRequestTarget(
  body: Record<string, unknown>,
): { provider: TaskWatchProvider; kind: TaskWatchKind; repo: string; number: number } | Response {
  const provider = (optionalString(body['provider']) ?? 'github') as TaskWatchProvider;
  if (!(TASK_WATCH_PROVIDERS as readonly string[]).includes(provider)) {
    return badRequestResponse('provider must be github.', 'INVALID_FIELD');
  }
  const kind = (optionalString(body['kind']) ?? 'pull_request') as TaskWatchKind;
  if (!(TASK_WATCH_KINDS as readonly string[]).includes(kind)) {
    return badRequestResponse('kind must be pull_request.', 'INVALID_FIELD');
  }
  const repo = normalizeGitHubRepository(body['repo']);
  if (!repo) {
    return badRequestResponse('repo must be a GitHub repository as owner/repo.', 'INVALID_FIELD');
  }
  const number = body['number'];
  if (
    typeof number !== 'number' ||
    !Number.isInteger(number) ||
    number < 1 ||
    number > MAX_PULL_REQUEST_NUMBER
  ) {
    return badRequestResponse(
      `number must be an integer between 1 and ${MAX_PULL_REQUEST_NUMBER}.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return { provider, kind, repo, number };
}

export function parseCreateTaskWatchBody(
  body: Record<string, unknown>,
): CreateTaskWatchBody | Response {
  return parsePullRequestTarget(body);
}

export function parseTaskWatchEventBody(
  body: Record<string, unknown>,
): IncomingTaskWatchEvent | Response {
  const target = parsePullRequestTarget(body);
  if (target instanceof Response) return target;
  const action = body['action'];
  if (typeof action !== 'string' || !(TASK_EVENT_ACTIONS as readonly string[]).includes(action)) {
    return badRequestResponse('action is not a supported pull request event.', 'INVALID_FIELD');
  }
  const rawHead = body['head_sha'];
  let headSha: string | null = null;
  if (rawHead !== undefined && rawHead !== null) {
    if (typeof rawHead !== 'string' || rawHead.length > MAX_HEAD_SHA_LENGTH) {
      return badRequestResponse('head_sha must be a short commit hash string.', 'INVALID_FIELD');
    }
    headSha = rawHead.trim() || null;
  }
  const rawDraft = body['draft'];
  let draft: boolean | null = null;
  if (rawDraft !== undefined && rawDraft !== null) {
    if (typeof rawDraft !== 'boolean') {
      return badRequestResponse('draft must be a boolean or null.', 'INVALID_FIELD');
    }
    draft = rawDraft;
  }
  const rawActor = body['actor'];
  let actor: string | null = null;
  if (rawActor !== undefined && rawActor !== null) {
    if (typeof rawActor !== 'string' || rawActor.length > MAX_ACTOR_LENGTH) {
      return badRequestResponse('actor must be a short string.', 'INVALID_FIELD');
    }
    actor = rawActor.trim() || null;
  }
  const actorKind = (optionalString(body['actor_kind']) ?? 'unknown') as TaskEventActorKind;
  if (!(TASK_EVENT_ACTOR_KINDS as readonly string[]).includes(actorKind)) {
    return badRequestResponse('actor_kind is not supported.', 'INVALID_FIELD');
  }
  const rawReviewBot = body['review_bot'];
  if (rawReviewBot !== undefined && typeof rawReviewBot !== 'boolean') {
    return badRequestResponse('review_bot must be a boolean.', 'INVALID_FIELD');
  }
  const rawDetail = body['detail'];
  let detail: string | null = null;
  if (rawDetail !== undefined && rawDetail !== null) {
    if (typeof rawDetail !== 'string') {
      return badRequestResponse('detail must be a string.', 'INVALID_FIELD');
    }
    detail = rawDetail.trim().slice(0, MAX_EVENT_DETAIL_LENGTH) || null;
  }
  const occurredAt =
    body['occurred_at'] === undefined || body['occurred_at'] === null
      ? null
      : parseOccurredAt(body['occurred_at']);
  if (occurredAt instanceof Response) return occurredAt;
  return {
    ...target,
    action: action as TaskEventAction,
    headSha,
    draft,
    actor,
    actorKind,
    reviewBot: rawReviewBot === true,
    detail,
    occurredAt,
  };
}

function parseOccurredAt(value: unknown): number | Response {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > Number.MAX_SAFE_INTEGER
  ) {
    return badRequestResponse(
      'occurred_at must be a non-negative integer timestamp.',
      'INVALID_FIELD',
    );
  }
  return value;
}

export function parseWatchEventsQuery(url: URL): { limit: number } | Response {
  const limitParam = url.searchParams.get('limit');
  if (!limitParam) return { limit: 50 };
  const limit = Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return badRequestResponse('limit must be an integer between 1 and 100.', 'FIELD_OUT_OF_RANGE');
  }
  return { limit };
}
