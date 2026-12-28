// Ask-user tool interception for the agent hook runtime.
//
// Hosts expose a structured question tool (Claude's AskUserQuestion, Codex's
// request_user_input, Grok/Pi's ask_user_question). On PreToolUse the hook asks
// Provon whether the team's project knowledge settles the question; an answer
// is delivered to the model as the blocking decision reason. When Provon has no
// sufficient evidence the tool runs normally so the host asks its person.
// PostToolUse captures the person's answer back into the question ledger.

import { compactHookEvent } from '../hook-event-phase.js';
import { debugLog, isTraceEnabled, type ResolvedTraceTarget } from './identity.js';

/** PreToolUse hosts give the hook ~10s; leave room for startup and response writing. */
const ASK_QUESTION_TIMEOUT_MS = 8_000;
const CAPTURE_TIMEOUT_MS = 5_000;
const MAX_CAPTURE_TEXT_LENGTH = 2_000;

export function isAskUserQuestionTool(toolName: string | undefined): boolean {
  if (!toolName) return false;
  const normalized = toolName.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return normalized === 'askuserquestion' || normalized === 'requestuserinput';
}

function apiBase(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export interface AskToolQuestionInput {
  source: string;
  toolName: string;
  arguments: unknown;
  sessionId?: string;
  toolUseId?: string;
  cwd?: string;
}

export interface AskToolAnswerResult {
  answered: boolean;
  answerText: string | null;
}

/**
 * Ask every trace-enabled target's project ledger for an answer the team
 * already knows. Targets that answer differently leave the question to the
 * person: the hook cannot tell which project's convention applies.
 */
export async function requestAskToolAnswer(
  targets: readonly ResolvedTraceTarget[],
  input: AskToolQuestionInput,
): Promise<AskToolAnswerResult> {
  const askTargets = targets.filter((target) => isTraceEnabled(target) && target.projectId);
  if (askTargets.length === 0) return { answered: false, answerText: null };
  const answers = await Promise.all(askTargets.map((target) => requestTargetAnswer(target, input)));
  const distinct = new Set(
    answers.flatMap((answer) => (answer.answered && answer.answerText ? [answer.answerText] : [])),
  );
  if (distinct.size === 0) return { answered: false, answerText: null };
  if (distinct.size > 1) {
    debugLog('questions ask: targets disagreed; leaving the question to the person');
    return { answered: false, answerText: null };
  }
  return { answered: true, answerText: [...distinct][0]! };
}

async function requestTargetAnswer(
  target: ResolvedTraceTarget,
  input: AskToolQuestionInput,
): Promise<AskToolAnswerResult> {
  const originRef: Record<string, string> = { agent: input.source.trim().toLowerCase() };
  if (input.sessionId) originRef.session_id = input.sessionId;
  if (input.toolUseId) originRef.tool_use_id = input.toolUseId;
  if (input.cwd) originRef.cwd = input.cwd;
  const body = {
    prompt: input.arguments,
    origin: 'ask_tool',
    origin_ref: originRef,
    ...(input.cwd ? { context: `Working directory: ${input.cwd}` } : {}),
  };
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
    const response = await fetch(
      `${apiBase(target.apiUrl)}/v1/projects/${encodeURIComponent(target.projectId)}/questions/ask`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(ASK_QUESTION_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      debugLog(`questions ask: HTTP ${response.status}`);
      return { answered: false, answerText: null };
    }
    const payload = (await response.json()) as {
      outcome?: unknown;
      question?: { answer?: { text?: unknown } | null } | null;
    };
    const answerText =
      typeof payload.question?.answer?.text === 'string' ? payload.question.answer.text.trim() : '';
    if (payload.outcome === 'answered' && answerText) {
      return { answered: true, answerText };
    }
    return { answered: false, answerText: null };
  } catch (error) {
    debugLog(`questions ask failed: ${error instanceof Error ? error.message : String(error)}`);
    return { answered: false, answerText: null };
  }
}

/** Reason delivered to the model when Provon answers on the team's behalf. */
export function askToolAnswerReason(answerText: string): string {
  return `The team's answer (answered by Provon from project rules and memories): ${answerText.trim()}\nUse this answer and continue; do not ask the user the same question again.`;
}

function normalizeToolInput(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

/** Question texts carried by an ask-user tool input, in the host's order. */
export function questionTextsFromToolInput(toolInput: unknown): string[] {
  const input = normalizeToolInput(toolInput);
  if (typeof input === 'string') return input.trim() ? [input.trim()] : [];
  const record = asRecord(input);
  if (!record) return [];
  if (Array.isArray(record.questions)) {
    return record.questions
      .map((entry) => {
        const item = asRecord(entry);
        return nonEmptyString(item?.question) ?? nonEmptyString(item?.text) ?? '';
      })
      .filter(Boolean);
  }
  return [nonEmptyString(record.question) ?? nonEmptyString(record.text) ?? ''].filter(Boolean);
}

function collectText(value: unknown, out: string[], depth = 0): void {
  if (depth > 6 || out.length >= 20) return;
  if (typeof value === 'string') {
    if (value.trim()) out.push(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectText(entry, out, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  for (const key of ['text', 'content', 'output', 'message', 'result']) {
    if (key in record) collectText(record[key], out, depth + 1);
  }
}

function collectPairs(value: unknown, pairs: Map<string, string>, depth = 0): void {
  if (depth > 6) return;
  if (Array.isArray(value)) {
    for (const entry of value) collectPairs(entry, pairs, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  const answers = record.answers;
  if (Array.isArray(answers)) {
    for (const entry of answers) {
      const item = asRecord(entry);
      if (!item) continue;
      const question = nonEmptyString(item.question) ?? nonEmptyString(item.header);
      const answer =
        nonEmptyString(item.answer) ??
        nonEmptyString(item.text) ??
        nonEmptyString(item.selected) ??
        (Array.isArray(item.selected)
          ? item.selected.filter((v): v is string => typeof v === 'string').join(', ')
          : undefined);
      if (question && answer) pairs.set(question, answer);
    }
  } else {
    const map = asRecord(answers);
    if (map) {
      for (const [question, answer] of Object.entries(map)) {
        const text =
          nonEmptyString(answer) ??
          (Array.isArray(answer)
            ? answer.filter((v): v is string => typeof v === 'string').join(', ')
            : undefined);
        if (question.trim() && text) pairs.set(question.trim(), text);
      }
    }
  }
  const question = nonEmptyString(record.question);
  const answer = nonEmptyString(record.answer);
  if (question && answer) pairs.set(question, answer);
  for (const key of ['content', 'output', 'result', 'tool_response', 'tool_output']) {
    if (key in record) collectPairs(record[key], pairs, depth + 1);
  }
}

/**
 * Extract question/answer pairs from a host's tool response. Handles structured
 * `answers` objects and Claude's `User has answered your questions: "Q"="A"`
 * text form.
 */
export function extractAskToolAnswerPairs(response: unknown): Map<string, string> {
  const pairs = new Map<string, string>();
  collectPairs(response, pairs);
  if (pairs.size === 0) {
    const texts: string[] = [];
    collectText(response, texts);
    const joined = texts.join('\n');
    const pattern = /"([^"]+)"\s*=\s*"([^"]*)"/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(joined)) !== null) {
      const question = match[1]?.trim();
      const answer = match[2]?.trim();
      if (question && answer) pairs.set(question, answer);
    }
  }
  return pairs;
}

function responseHasStructuredAnswers(response: unknown, depth = 0): boolean {
  if (depth > 6) return false;
  if (typeof response === 'string') {
    const trimmed = response.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return false;
    try {
      return responseHasStructuredAnswers(JSON.parse(trimmed) as unknown, depth + 1);
    } catch {
      return false;
    }
  }
  if (Array.isArray(response)) {
    return response.some((entry) => responseHasStructuredAnswers(entry, depth + 1));
  }
  const record = asRecord(response);
  if (!record) return false;
  const answers = record.answers;
  if (Array.isArray(answers) || asRecord(answers)) return true;
  for (const key of [
    'message',
    'content',
    'output',
    'result',
    'tool_response',
    'tool_output',
    'text',
    'response',
  ]) {
    if (key in record && responseHasStructuredAnswers(record[key], depth + 1)) return true;
  }
  return false;
}

function genericResponseText(response: unknown): string | null {
  const texts: string[] = [];
  collectText(response, texts);
  const text = texts.join('\n').trim();
  if (!text) return null;
  return text.length > MAX_CAPTURE_TEXT_LENGTH ? text.slice(0, MAX_CAPTURE_TEXT_LENGTH) : text;
}

/**
 * Build the `/questions/captured` body for a PostToolUse ask-user response.
 * Returns null when the tool call has no idempotency identity or the answer
 * cannot be mapped onto the asked questions.
 */
export function buildCapturedAnswerBody(input: {
  source: string;
  toolInput: unknown;
  response: unknown;
  sessionId?: string;
  toolUseId?: string;
  cwd?: string;
}): Record<string, unknown> | null {
  const source = input.source.trim().toLowerCase();
  const sessionId = input.sessionId?.trim();
  const toolUseId = input.toolUseId?.trim();
  if (!source || !sessionId || !toolUseId) return null;
  const toolInput = normalizeToolInput(input.toolInput);
  const questions = questionTextsFromToolInput(toolInput);
  const pairs = extractAskToolAnswerPairs(input.response);

  let answer: Record<string, unknown> | null = null;
  if (questions.length === 1) {
    const question = questions[0]!;
    const matched =
      pairs.get(question) ??
      pairs.get(question.trim()) ??
      (pairs.size === 1 ? [...pairs.values()][0] : undefined);
    const value =
      matched ??
      (responseHasStructuredAnswers(input.response)
        ? undefined
        : genericResponseText(input.response));
    if (value) answer = { text: value };
  } else if (questions.length > 1) {
    const items: { index: number; selected: string[]; text: string }[] = [];
    let complete = true;
    questions.forEach((question, index) => {
      const value = pairs.get(question) ?? pairs.get(question.trim());
      if (!value) {
        complete = false;
        return;
      }
      items.push({ index, selected: [], text: value });
    });
    if (complete && items.length === questions.length) answer = { items };
  }
  if (!answer) return null;

  const originRef: Record<string, string> = {
    agent: source,
    session_id: sessionId,
    tool_use_id: toolUseId,
  };
  if (input.cwd) originRef.cwd = input.cwd;
  return {
    external_key: `ask:${source}:${sessionId}:${toolUseId}`,
    prompt: toolInput,
    origin: 'ask_tool',
    origin_ref: originRef,
    answer,
  };
}

/** PostToolUse capture: send a person's host answer into the question ledger. */
export async function captureAskToolAnswerFromHook(input: {
  targets: readonly ResolvedTraceTarget[];
  source: string;
  hookName: string;
  payload: Record<string, unknown>;
}): Promise<void> {
  if (compactHookEvent(input.hookName) !== 'posttooluse') return;
  const payload = input.payload;
  const nested =
    asRecord(payload.tool) ?? asRecord(payload.tool_call) ?? asRecord(payload.toolCall) ?? null;
  const toolName =
    nonEmptyString(payload.tool_name) ??
    nonEmptyString(payload.toolName) ??
    nonEmptyString(nested?.name);
  if (!isAskUserQuestionTool(toolName)) return;
  const body = buildCapturedAnswerBody({
    source: input.source,
    toolInput:
      payload.tool_input ?? payload.toolInput ?? payload.arguments ?? payload.input ?? payload.args,
    response:
      payload.tool_response ??
      payload.toolResponse ??
      payload.tool_output ??
      payload.toolOutput ??
      payload.tool_result ??
      payload.toolResult ??
      payload.result,
    ...((nonEmptyString(payload.session_id) ?? nonEmptyString(payload.sessionId))
      ? { sessionId: nonEmptyString(payload.session_id) ?? nonEmptyString(payload.sessionId) }
      : {}),
    ...((nonEmptyString(payload.tool_use_id) ?? nonEmptyString(payload.toolUseId))
      ? { toolUseId: nonEmptyString(payload.tool_use_id) ?? nonEmptyString(payload.toolUseId) }
      : {}),
    ...(nonEmptyString(payload.cwd) ? { cwd: nonEmptyString(payload.cwd) } : {}),
  });
  if (!body) return;
  const targets = input.targets.filter((target) => isTraceEnabled(target) && target.projectId);
  await Promise.all(targets.map((target) => postCapturedAnswer(target, body)));
}

async function postCapturedAnswer(
  target: ResolvedTraceTarget,
  body: Record<string, unknown>,
): Promise<void> {
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (target.apiKey) headers.authorization = `Bearer ${target.apiKey}`;
    const response = await fetch(
      `${apiBase(target.apiUrl)}/v1/projects/${encodeURIComponent(target.projectId)}/questions/captured`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(CAPTURE_TIMEOUT_MS),
      },
    );
    if (!response.ok) debugLog(`questions captured: HTTP ${response.status}`);
  } catch (error) {
    debugLog(
      `questions captured failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
