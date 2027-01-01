import {
  AGENT_TASK_CLAIM_WAIT_MAX_MS,
  MAX_AGENT_TASK_ANSWER_LENGTH,
  MAX_AGENT_TASK_ATTACHMENT_IMAGES,
  MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES,
  MAX_AGENT_TASK_COMMENT_LENGTH,
  MAX_AGENT_TASK_CONTEXT_REFS,
  MAX_AGENT_TASK_PROMPT_LENGTH,
  MAX_AGENT_TASK_QUESTION_LENGTH,
  decodeAgentTaskListCursor,
  isAgentTaskMessageKind,
  isAgentTaskStatusGroup,
  normalizeAgentTaskContextRefs,
  normalizeTaskSourceFolders,
  parseTaskRunnerLaunchProfile,
  TaskRunnerLaunchProfileError,
  type AgentTaskContextRef,
  type AgentTaskMessageKind,
  type AgentTaskStatusGroup,
  type TaskRunnerCapabilities,
  type TaskRunnerCheckResult,
  type TaskRunnerLaunchProfile,
  type TaskRunnerModelOption,
  type TaskRunSelection,
  type TaskSourceFolder,
} from '@provon/tasks/tasks';
import { badRequestResponse, jsonErrorResponse } from '../http/hono/responses.js';
import {
  isRecord,
  optionalString,
  readJsonObject,
  stringArrayField,
} from '../http/request/payload.js';
import { validateTaskImages, type TaskImageInput } from './task-images.js';

export interface RegisterRunnerBody {
  deviceId: string;
  deviceName: string;
  agent: string;
  agentVersion: string | null;
  capabilities: TaskRunnerCapabilities;
  agentCredentialKeyId: string | null;
}

export interface CreateAgentTaskBody {
  runnerId: string;
  prompt: string;
  model: string | null;
  reasoningEffort: string | null;
  contextRefs: AgentTaskContextRef[];
  images: TaskImageInput[];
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

const MAX_DEVICE_ID_LENGTH = 128;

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
  const rawAgentCredentialKeyId = body['agent_credential_key_id'];
  const agentCredentialKeyId =
    rawAgentCredentialKeyId === null ? null : optionalString(rawAgentCredentialKeyId);
  if (agentCredentialKeyId === null && rawAgentCredentialKeyId !== null) {
    return badRequestResponse(
      'agent_credential_key_id must be a key id or null.',
      'FIELD_REQUIRED',
    );
  }
  return {
    deviceId,
    deviceName,
    agent,
    agentVersion: optionalString(body['agent_version']),
    capabilities: parseCapabilities(body['capabilities']),
    agentCredentialKeyId,
  };
}

function parseCapabilities(value: unknown): TaskRunnerCapabilities {
  if (!isRecord(value) || !Array.isArray(value['models'])) {
    return {
      models: [],
      model_discovery: { source: 'fallback', reason: 'Live model discovery was not reported.' },
    };
  }
  const sessionResume = value['session_resume'] === true;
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
  const rawDiscovery = value['model_discovery'];
  const discovery = isRecord(rawDiscovery) ? rawDiscovery : null;
  const source = discovery?.['source'] === 'probe' ? 'probe' : 'fallback';
  const rawReason = discovery?.['reason'];
  const reason = typeof rawReason === 'string' && rawReason.trim() ? rawReason.trim() : null;
  return {
    models,
    model_discovery: {
      source,
      reason: source === 'fallback' ? (reason ?? 'Live model discovery was not reported.') : reason,
    },
    ...(sessionResume ? { session_resume: true } : {}),
  };
}

export function parseRunnerAcceptanceBody(
  body: Record<string, unknown>,
): { acceptingTasks: boolean } | Response {
  if (typeof body['accepting_tasks'] !== 'boolean') {
    return badRequestResponse('accepting_tasks must be a boolean.', 'INVALID_FIELD');
  }
  return { acceptingTasks: body['accepting_tasks'] };
}

export function parseRunnerLaunchProfileBody(
  body: Record<string, unknown>,
): TaskRunnerLaunchProfile | Response {
  const command = body['command'];
  const argumentsText = body['arguments_text'];
  if (command !== null && typeof command !== 'string') {
    return badRequestResponse('command must be a string or null.', 'INVALID_FIELD');
  }
  if (typeof argumentsText !== 'string') {
    return badRequestResponse('arguments_text must be a string.', 'INVALID_FIELD');
  }
  try {
    return parseTaskRunnerLaunchProfile({ command, arguments_text: argumentsText });
  } catch (error) {
    if (error instanceof TaskRunnerLaunchProfileError) {
      return badRequestResponse(error.message, 'INVALID_FIELD');
    }
    throw error;
  }
}

export function parseRunnerCheckResultBody(
  body: Record<string, unknown>,
): { result: TaskRunnerCheckResult | null; error: string | null } | Response {
  const rawResult = body['result'];
  const rawError = body['error'];
  if (rawError !== null && typeof rawError !== 'string') {
    return badRequestResponse('error must be a string or null.', 'INVALID_FIELD');
  }
  const error = typeof rawError === 'string' ? rawError.trim() : null;
  if (rawResult === null) {
    if (!error) {
      return badRequestResponse('A failed check needs a non-empty error.', 'INVALID_FIELD');
    }
    if (error.length > MAX_ERROR_MESSAGE_LENGTH) {
      return badRequestResponse('error is too long.', 'FIELD_OUT_OF_RANGE');
    }
    return { result: null, error };
  }
  if (!isRecord(rawResult) || error !== null) {
    return badRequestResponse(
      'A successful check needs a result object and error:null.',
      'INVALID_FIELD',
    );
  }
  const checkedCommand = optionalString(rawResult['checked_command']);
  const agentVersion = rawResult['agent_version'];
  const modelSource = rawResult['model_source'];
  const modelReason = rawResult['model_reason'];
  if (
    !checkedCommand ||
    (agentVersion !== null && typeof agentVersion !== 'string') ||
    (modelSource !== 'probe' && modelSource !== 'fallback') ||
    (modelReason !== null && typeof modelReason !== 'string')
  ) {
    return badRequestResponse(
      'The check result has invalid executable or model facts.',
      'INVALID_FIELD',
    );
  }
  const capabilities = parseCapabilities({ models: rawResult['models'] });
  return {
    result: {
      checked_command: checkedCommand,
      agent_version: optionalString(agentVersion),
      models: capabilities.models,
      model_source: modelSource,
      model_reason: optionalString(modelReason),
    },
    error: null,
  };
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
    images: [],
  };
}

export async function parseCreateAgentTaskRequest(
  request: Request,
): Promise<CreateAgentTaskBody | Response> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('multipart/form-data')) {
    const body = await readJsonObject(request);
    if (body instanceof Response) return body;
    return parseCreateAgentTaskBody(body);
  }
  const form = await request.formData().catch(() => null);
  if (!form) {
    return badRequestResponse(
      'Request body must be valid multipart form data.',
      'INVALID_MULTIPART',
    );
  }
  const runnerId = optionalString(form.get('runner_id'));
  if (!runnerId) return badRequestResponse('runner_id is required.', 'FIELD_REQUIRED');
  const rawPrompt = form.get('prompt');
  if (rawPrompt !== null && typeof rawPrompt !== 'string') {
    return badRequestResponse('prompt must be text.', 'INVALID_FIELD');
  }
  const prompt = (rawPrompt ?? '').trim();
  if (prompt.length > MAX_AGENT_TASK_PROMPT_LENGTH) {
    return badRequestResponse(
      `prompt must be at most ${MAX_AGENT_TASK_PROMPT_LENGTH} characters.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  const contextRefs = parseFormContextRefs(form.get('context_refs'));
  if (contextRefs instanceof Response) return contextRefs;
  const images = await parseTaskImages(form);
  if (images instanceof Response) return images;
  if (!prompt && images.length === 0) {
    return badRequestResponse('prompt or at least one image is required.', 'FIELD_REQUIRED');
  }
  return {
    runnerId,
    prompt,
    model: optionalString(form.get('model')),
    reasoningEffort: optionalString(form.get('reasoning_effort')),
    contextRefs,
    images,
  };
}

function parseFormContextRefs(value: FormDataEntryValue | null): AgentTaskContextRef[] | Response {
  if (value === null) return [];
  if (typeof value !== 'string') {
    return badRequestResponse('context_refs must be JSON text.', 'INVALID_FIELD');
  }
  const trimmed = value.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return badRequestResponse('context_refs must be valid JSON.', 'INVALID_FIELD');
  }
  if (!Array.isArray(parsed)) {
    return badRequestResponse('context_refs must be an array.', 'INVALID_FIELD');
  }
  if (parsed.length > MAX_AGENT_TASK_CONTEXT_REFS) {
    return badRequestResponse(
      `context_refs must contain at most ${MAX_AGENT_TASK_CONTEXT_REFS} entries.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return normalizeAgentTaskContextRefs(parsed);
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

export function parseRunAttempt(body: Record<string, unknown>): number | Response {
  const attempt = body['attempt'];
  if (typeof attempt !== 'number' || !Number.isInteger(attempt) || attempt < 1) {
    return badRequestResponse('attempt must be a positive integer.', 'FIELD_REQUIRED');
  }
  return attempt;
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

const MAX_TASK_LIST_QUERY_LENGTH = 200;

export function parseTaskListQuery(url: URL):
  | {
      status: AgentTaskStatusGroup | null;
      limit: number;
      query: string | null;
      cursor: string | null;
    }
  | Response {
  const statusParam = optionalString(url.searchParams.get('status') ?? undefined);
  let status: AgentTaskStatusGroup | null = null;
  if (statusParam) {
    if (!isAgentTaskStatusGroup(statusParam)) {
      return badRequestResponse('status is not a valid task status group.', 'INVALID_FIELD');
    }
    status = statusParam;
  }
  const queryParam = (url.searchParams.get('query') ?? '').trim();
  if (queryParam.length > MAX_TASK_LIST_QUERY_LENGTH) {
    return badRequestResponse(
      `query must be at most ${MAX_TASK_LIST_QUERY_LENGTH} characters.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  const cursorParam = (url.searchParams.get('cursor') ?? '').trim();
  if (cursorParam && !decodeAgentTaskListCursor(cursorParam)) {
    return badRequestResponse('cursor is not valid.', 'INVALID_FIELD');
  }
  const limitParam = url.searchParams.get('limit');
  if (!limitParam) {
    return {
      status,
      limit: 50,
      query: queryParam || null,
      cursor: cursorParam || null,
    };
  }
  const limit = Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return badRequestResponse('limit must be an integer between 1 and 100.', 'FIELD_OUT_OF_RANGE');
  }
  return { status, limit, query: queryParam || null, cursor: cursorParam || null };
}

export function parseMessagesQuery(
  url: URL,
): { runId: string | null; afterSeq: number; limit: number; allRuns: boolean } | Response {
  const runId = optionalString(url.searchParams.get('run_id') ?? undefined) ?? null;
  const allRunsParam = (url.searchParams.get('all_runs') ?? '').toLowerCase();
  const allRuns = allRunsParam === '1' || allRunsParam === 'true';
  if (allRuns && runId) {
    return badRequestResponse('all_runs cannot be combined with run_id.', 'INVALID_FIELD');
  }
  const afterSeqParam = url.searchParams.get('after_seq');
  let afterSeq = 0;
  if (afterSeqParam) {
    if (allRuns) {
      return badRequestResponse('after_seq cannot be combined with all_runs.', 'INVALID_FIELD');
    }
    const parsed = Number(afterSeqParam);
    if (!Number.isInteger(parsed) || parsed < 0) {
      return badRequestResponse('after_seq must be a non-negative integer.', 'FIELD_OUT_OF_RANGE');
    }
    afterSeq = parsed;
  }
  const limitParam = url.searchParams.get('limit');
  if (!limitParam) return { runId, afterSeq, limit: 500, allRuns };
  const limit = Number(limitParam);
  if (!Number.isInteger(limit) || limit < 1 || limit > 2_000) {
    return badRequestResponse('limit must be an integer between 1 and 2000.', 'FIELD_OUT_OF_RANGE');
  }
  return { runId, afterSeq, limit, allRuns };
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

export interface ParsedTaskMessageRequest {
  text: string;
  images: TaskImageInput[];
  replyToCommentId: string | null;
  selection?: TaskRunSelection;
}

interface TaskMessageRequestOptions {
  field: string;
  maxLength: number;
  /** Whether an empty message with no images is accepted (for an optional note). */
  allowEmpty: boolean;
  /** Whether the request may name the comment it replies to. */
  allowReplyTo?: boolean;
  allowRunSelection?: boolean;
}

const MAX_COMMENT_ID_LENGTH = 128;

function parseRunSelection(
  read: (field: string) => unknown,
): TaskRunSelection | undefined | Response {
  const runnerId = read('runner_id');
  const model = read('model');
  const reasoningEffort = read('reasoning_effort');
  if (runnerId == null && model == null && reasoningEffort == null) return undefined;
  if (
    typeof runnerId !== 'string' ||
    !runnerId.trim() ||
    runnerId.length > 128 ||
    (model != null && (typeof model !== 'string' || model.length > 256)) ||
    (reasoningEffort != null &&
      (typeof reasoningEffort !== 'string' || reasoningEffort.length > 128))
  ) {
    return badRequestResponse(
      'A valid runner_id and optional model settings are required.',
      'INVALID_FIELD',
    );
  }
  return {
    runner_id: runnerId.trim(),
    model: optionalString(model),
    reasoning_effort: optionalString(reasoningEffort),
  };
}

function parseReplyToCommentId(value: unknown): string | null | Response {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    return badRequestResponse('reply_to_comment_id must be a string.', 'INVALID_FIELD');
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_COMMENT_ID_LENGTH) {
    return badRequestResponse('reply_to_comment_id is too long.', 'FIELD_OUT_OF_RANGE');
  }
  return trimmed;
}

async function parseTaskMessageRequest(
  request: Request,
  options: TaskMessageRequestOptions,
): Promise<ParsedTaskMessageRequest | Response> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
  if (!contentType.startsWith('multipart/form-data')) {
    const body = await readJsonObject(request, { allowEmpty: options.allowEmpty });
    if (body instanceof Response) return body;
    const raw = body[options.field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      return badRequestResponse(`${options.field} must be a string.`, 'INVALID_FIELD');
    }
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length > options.maxLength) {
      return badRequestResponse(
        `${options.field} must be at most ${options.maxLength} characters.`,
        'FIELD_OUT_OF_RANGE',
      );
    }
    if (!text && !options.allowEmpty) {
      return badRequestResponse(`${options.field} is required.`, 'FIELD_REQUIRED');
    }
    const replyToCommentId = options.allowReplyTo
      ? parseReplyToCommentId(body['reply_to_comment_id'])
      : null;
    if (replyToCommentId instanceof Response) return replyToCommentId;
    const selection = options.allowRunSelection
      ? parseRunSelection((field) => body[field])
      : undefined;
    if (selection instanceof Response) return selection;
    return { text, images: [], replyToCommentId, ...(selection ? { selection } : {}) };
  }

  const form = await request.formData().catch(() => null);
  if (!form) {
    return badRequestResponse(
      'Request body must be valid multipart form data.',
      'INVALID_MULTIPART',
    );
  }
  const rawText = form.get(options.field);
  if (rawText !== null && typeof rawText !== 'string') {
    return badRequestResponse(`${options.field} must be text.`, 'INVALID_FIELD');
  }
  const text = (rawText ?? '').trim();
  if (text.length > options.maxLength) {
    return badRequestResponse(
      `${options.field} must be at most ${options.maxLength} characters.`,
      'FIELD_OUT_OF_RANGE',
    );
  }

  const images = await parseTaskImages(form);
  if (images instanceof Response) return images;
  if (!text && images.length === 0 && !options.allowEmpty) {
    return badRequestResponse(
      `${options.field} or at least one image is required.`,
      'FIELD_REQUIRED',
    );
  }
  const replyToCommentId = options.allowReplyTo
    ? parseReplyToCommentId(form.get('reply_to_comment_id'))
    : null;
  if (replyToCommentId instanceof Response) return replyToCommentId;
  const selection = options.allowRunSelection
    ? parseRunSelection((field) => form.get(field))
    : undefined;
  if (selection instanceof Response) return selection;
  return { text, images, replyToCommentId, ...(selection ? { selection } : {}) };
}

async function parseTaskImages(form: FormData): Promise<TaskImageInput[] | Response> {
  const entries = form.getAll('images');
  if (entries.length > MAX_AGENT_TASK_ATTACHMENT_IMAGES) {
    return jsonErrorResponse(
      400,
      'TOO_MANY_IMAGES',
      `A message can include at most ${MAX_AGENT_TASK_ATTACHMENT_IMAGES} images.`,
    );
  }
  const images: TaskImageInput[] = [];
  for (const entry of entries) {
    if (typeof entry === 'string') {
      return badRequestResponse('images must be file uploads.', 'INVALID_FIELD');
    }
    if (entry.size > MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES) {
      return jsonErrorResponse(
        413,
        'IMAGE_TOO_LARGE',
        `Each image must be ${MAX_AGENT_TASK_ATTACHMENT_IMAGE_BYTES / (1024 * 1024)} MB or smaller.`,
      );
    }
    const bytes = new Uint8Array(await entry.arrayBuffer());
    images.push({
      filename: safeImageFilename(entry.name),
      mimeType: entry.type.toLowerCase(),
      bytes,
    });
  }
  const invalid = validateTaskImages(images);
  if (invalid) return jsonErrorResponse(invalid.status, invalid.code, invalid.message);
  return images;
}

function safeImageFilename(name: string): string | null {
  const base = name.split(/[\\/]/).pop()?.trim() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .slice(0, 200)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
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

export function parseCommentRequest(
  request: Request,
): Promise<ParsedTaskMessageRequest | Response> {
  return parseTaskMessageRequest(request, {
    field: 'body',
    maxLength: MAX_AGENT_TASK_COMMENT_LENGTH,
    allowEmpty: false,
    allowReplyTo: true,
  });
}

export function parseRequestChangesRequest(
  request: Request,
): Promise<ParsedTaskMessageRequest | Response> {
  return parseTaskMessageRequest(request, {
    field: 'feedback',
    allowRunSelection: true,
    maxLength: MAX_AGENT_TASK_COMMENT_LENGTH,
    allowEmpty: false,
  });
}

export function parseContinueTaskRequest(
  request: Request,
): Promise<ParsedTaskMessageRequest | Response> {
  return parseTaskMessageRequest(request, {
    field: 'note',
    allowRunSelection: true,
    maxLength: MAX_AGENT_TASK_COMMENT_LENGTH,
    allowEmpty: true,
  });
}

export function parseQueuedFollowUpRequest(
  request: Request,
): Promise<ParsedTaskMessageRequest | Response> {
  return parseTaskMessageRequest(request, {
    field: 'text',
    allowRunSelection: true,
    maxLength: MAX_AGENT_TASK_COMMENT_LENGTH,
    allowEmpty: false,
  });
}

export async function parseQueuedFollowUpUpdateRequest(
  request: Request,
): Promise<{ text: string } | Response> {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const raw = body['text'];
  if (typeof raw !== 'string') {
    return badRequestResponse('text must be a string.', 'INVALID_FIELD');
  }
  const text = raw.trim();
  if (!text) return badRequestResponse('text is required.', 'FIELD_REQUIRED');
  if (text.length > MAX_AGENT_TASK_COMMENT_LENGTH) {
    return badRequestResponse(
      `text must be at most ${MAX_AGENT_TASK_COMMENT_LENGTH} characters.`,
      'FIELD_OUT_OF_RANGE',
    );
  }
  return { text };
}

export function parseAnswerQuestionRequest(
  request: Request,
): Promise<ParsedTaskMessageRequest | Response> {
  return parseTaskMessageRequest(request, {
    field: 'answer',
    allowRunSelection: true,
    maxLength: MAX_AGENT_TASK_ANSWER_LENGTH,
    allowEmpty: false,
  });
}
