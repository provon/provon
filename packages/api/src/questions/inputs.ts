import {
  MAX_QUESTION_CONTEXT_LENGTH,
  askToolExternalKey,
  isQuestionOrigin,
  isQuestionStatus,
  type QuestionAnswerItem,
  type QuestionOrigin,
  type QuestionOriginRef,
  type QuestionPrompt,
  type QuestionStatus,
} from '@provon/questions/questions';
import { parseQuestionPrompt } from '@provon/questions/resolution';
import { badRequestResponse } from '../http/hono/responses.js';
import { isRecord } from '../http/request/payload.js';

const MAX_EXTERNAL_KEY_LENGTH = 400;
const MAX_LIST_LIMIT = 200;
const DEFAULT_LIST_LIMIT = 50;
const MAX_ORIGIN_REF_LENGTH = 1_024;
const MAX_ANSWER_ITEMS = 8;

export interface AskQuestionBody {
  prompt: QuestionPrompt;
  origin: QuestionOrigin;
  originRef: QuestionOriginRef;
  externalKey: string | null;
  context: string | null;
}

export interface AnswerQuestionBody {
  text?: string;
  items?: QuestionAnswerItem[];
}

export interface CapturedAnswerBody {
  externalKey: string;
  prompt: QuestionPrompt | null;
  context: string | null;
  origin: QuestionOrigin;
  originRef: QuestionOriginRef;
  answer: AnswerQuestionBody;
}

export interface QuestionListQuery {
  status: QuestionStatus | null;
  origin: QuestionOrigin | null;
  externalKey: string | null;
  limit: number;
}

function parseOriginRef(raw: unknown): QuestionOriginRef | Response {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) return badRequestResponse('origin_ref must be an object.', 'INVALID_FIELD');
  const ref: QuestionOriginRef = {};
  const fields: (keyof QuestionOriginRef)[] = [
    'task_id',
    'task_question_id',
    'run_id',
    'session_id',
    'tool_use_id',
    'conversation_id',
    'cwd',
    'agent',
  ];
  for (const field of fields) {
    const value = raw[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') {
      return badRequestResponse(`origin_ref.${field} must be a string.`, 'INVALID_FIELD');
    }
    const trimmed = value.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_ORIGIN_REF_LENGTH) {
      return badRequestResponse(`origin_ref.${field} is too long.`, 'INVALID_FIELD');
    }
    ref[field] = trimmed;
  }
  return ref;
}

function parsePromptField(raw: unknown): QuestionPrompt | Response {
  const prompt = parseQuestionPrompt(raw);
  if (!prompt) {
    return badRequestResponse(
      'prompt must be a non-empty question, questions list, or { text } object within bounds.',
      'INVALID_QUESTION_PROMPT',
    );
  }
  return prompt;
}

function parseExternalKey(raw: unknown): string | null | Response {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    return badRequestResponse('external_key must be a string.', 'INVALID_FIELD');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_EXTERNAL_KEY_LENGTH) {
    return badRequestResponse('external_key is too long.', 'INVALID_FIELD');
  }
  return trimmed;
}

function parseOriginField(raw: unknown): QuestionOrigin | Response {
  if (raw === undefined || raw === null) return 'api';
  if (!isQuestionOrigin(raw)) {
    return badRequestResponse('origin must be task, ask_tool, or api.', 'INVALID_FIELD');
  }
  return raw;
}

function parseContextField(raw: unknown): string | null | Response {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    return badRequestResponse('context must be a string.', 'INVALID_FIELD');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_QUESTION_CONTEXT_LENGTH);
}

/**
 * Parse an ask request. Accepts a normalized `prompt` field (string, questions
 * list, or `{ text }`) together with provenance fields; the host hook shape
 * (`questions`, `text`) is accepted directly as well.
 */
export function parseAskQuestionBody(body: Record<string, unknown>): AskQuestionBody | Response {
  const rawPrompt = body['prompt'] ?? body['questions'] ?? body['text'];
  const prompt = parsePromptField(rawPrompt);
  if (prompt instanceof Response) return prompt;

  const origin = parseOriginField(body['origin']);
  if (origin instanceof Response) return origin;

  const originRef = parseOriginRef(body['origin_ref']);
  if (originRef instanceof Response) return originRef;

  const explicitKey = parseExternalKey(body['external_key']);
  if (explicitKey instanceof Response) return explicitKey;

  const context = parseContextField(body['context']);
  if (context instanceof Response) return context;

  const derivedKey =
    explicitKey ??
    askToolExternalKey({
      source: originRef.agent ?? '',
      sessionId: originRef.session_id ?? null,
      toolUseId: originRef.tool_use_id ?? null,
    });

  return { prompt, origin, originRef, externalKey: derivedKey, context };
}

function parseAnswerItems(raw: unknown): QuestionAnswerItem[] | Response {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_ANSWER_ITEMS) {
    return badRequestResponse(
      'items must be a non-empty answer list within bounds.',
      'INVALID_FIELD',
    );
  }
  const items: QuestionAnswerItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) {
      return badRequestResponse('each answer item must be an object.', 'INVALID_FIELD');
    }
    const index = entry['index'];
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      return badRequestResponse(
        'answer item index must be a non-negative integer.',
        'INVALID_FIELD',
      );
    }
    const selectedRaw = entry['selected'];
    if (selectedRaw !== undefined && !Array.isArray(selectedRaw)) {
      return badRequestResponse('answer item selected must be a list of labels.', 'INVALID_FIELD');
    }
    const selected = (selectedRaw ?? []).map((value) => {
      if (typeof value !== 'string') return null;
      return value.trim();
    });
    if (selected.some((value) => value === null)) {
      return badRequestResponse('answer item selected labels must be strings.', 'INVALID_FIELD');
    }
    const textRaw = entry['text'];
    if (textRaw !== undefined && textRaw !== null && typeof textRaw !== 'string') {
      return badRequestResponse('answer item text must be a string.', 'INVALID_FIELD');
    }
    items.push({
      index,
      selected: (selected as string[]).filter(Boolean),
      text: typeof textRaw === 'string' ? textRaw.trim() || null : null,
    });
  }
  return items;
}

function parseAnswerValue(raw: unknown): AnswerQuestionBody | Response {
  if (typeof raw === 'string') return { text: raw };
  if (!isRecord(raw)) {
    return badRequestResponse('answer must be a string or { text, items }.', 'INVALID_FIELD');
  }
  const result: AnswerQuestionBody = {};
  if (raw['text'] !== undefined && raw['text'] !== null) {
    if (typeof raw['text'] !== 'string') {
      return badRequestResponse('answer text must be a string.', 'INVALID_FIELD');
    }
    result.text = raw['text'];
  }
  if (raw['items'] !== undefined && raw['items'] !== null) {
    const items = parseAnswerItems(raw['items']);
    if (items instanceof Response) return items;
    result.items = items;
  }
  if (result.text === undefined && result.items === undefined) {
    return badRequestResponse('answer must include text or items.', 'FIELD_REQUIRED');
  }
  return result;
}

export function parseAnswerQuestionBody(
  body: Record<string, unknown>,
): AnswerQuestionBody | Response {
  const raw = body['answer'] !== undefined ? body['answer'] : body;
  return parseAnswerValue(raw);
}

export function parseCapturedAnswerBody(
  body: Record<string, unknown>,
): CapturedAnswerBody | Response {
  const externalKey = parseExternalKey(body['external_key']);
  if (externalKey instanceof Response) return externalKey;
  if (!externalKey) {
    return badRequestResponse('external_key is required.', 'FIELD_REQUIRED');
  }

  let prompt: QuestionPrompt | null = null;
  const rawPrompt = body['prompt'] ?? body['questions'] ?? body['text'];
  if (rawPrompt !== undefined && rawPrompt !== null) {
    const parsed = parsePromptField(rawPrompt);
    if (parsed instanceof Response) return parsed;
    prompt = parsed;
  }

  const context = parseContextField(body['context']);
  if (context instanceof Response) return context;

  const origin = parseOriginField(body['origin']);
  if (origin instanceof Response) return origin;

  const originRef = parseOriginRef(body['origin_ref']);
  if (originRef instanceof Response) return originRef;

  const answer = parseAnswerValue(body['answer']);
  if (answer instanceof Response) return answer;

  return { externalKey, prompt, context, origin, originRef, answer };
}

export function parseQuestionListQuery(url: URL): QuestionListQuery | Response {
  const statusRaw = url.searchParams.get('status');
  let status: QuestionStatus | null = null;
  if (statusRaw) {
    if (!isQuestionStatus(statusRaw)) {
      return badRequestResponse('status must be open, answered, or withdrawn.', 'INVALID_FIELD');
    }
    status = statusRaw;
  }
  const originRaw = url.searchParams.get('origin');
  let origin: QuestionOrigin | null = null;
  if (originRaw) {
    if (!isQuestionOrigin(originRaw)) {
      return badRequestResponse('origin must be task, ask_tool, or api.', 'INVALID_FIELD');
    }
    origin = originRaw;
  }
  const limitRaw = url.searchParams.get('limit');
  let limit = DEFAULT_LIST_LIMIT;
  if (limitRaw) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      return badRequestResponse('limit must be a positive integer.', 'INVALID_FIELD');
    }
    limit = Math.min(parsed, MAX_LIST_LIMIT);
  }
  const externalKeyRaw = url.searchParams.get('external_key')?.trim();
  if (externalKeyRaw && externalKeyRaw.length > MAX_EXTERNAL_KEY_LENGTH) {
    return badRequestResponse('external_key is too long.', 'INVALID_FIELD');
  }
  return { status, origin, externalKey: externalKeyRaw || null, limit };
}
