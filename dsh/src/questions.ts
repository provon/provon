// Ask-user tool support for the DeepSeek Harness plugin.
//
// When the agent calls a question tool, the plugin asks the project's question
// ledger for an evidence-backed answer before the host asks its person. An
// answer is returned as a blocking tool decision reason; an abstention lets the
// normal host question flow run. The person's eventual answer arrives as a
// `tool/result` session event and is captured back into the ledger so it can
// answer the next time (and become durable memory).

import { asRecord, recordField, stringField } from './content.js';

const MAX_CAPTURE_TEXT_LENGTH = 2_000;
const MAX_PENDING_QUESTIONS = 100;

function normalizeToolName(toolName: string): string {
  return toolName.replace(/[^a-z0-9]/gi, '').toLowerCase();
}

/**
 * Host question tools. `ask_user_question` is DeepSeek Harness's built-in tool
 * (`@deepseek-ai/dsh-tool-ask-user`); the others cover Claude Code, Codex and
 * compatible hosts that route their question tool through the same hook.
 */
const ASK_TOOL_NAMES = new Set(
  ['ask_user_question', 'AskUserQuestion', 'request_user_input', 'ask_user', 'ask_question'].map(
    normalizeToolName,
  ),
);

export function isAskUserQuestionTool(toolName: string | undefined): boolean {
  return typeof toolName === 'string' && ASK_TOOL_NAMES.has(normalizeToolName(toolName));
}

/** Reason delivered to the model when Provon answers on the team's behalf. */
export function askToolAnswerReason(answerText: string): string {
  return `The team's answer (answered by Provon from project rules and memories): ${answerText.trim()}\nUse this answer and continue; do not ask the user the same question again.`;
}

/** Request body for `POST /v1/projects/:id/questions/ask`. */
export function buildAskQuestionRequest(input: {
  sessionId: string;
  callId: string;
  cwd?: string;
  toolArguments: unknown;
}): { prompt: unknown; originRef: Record<string, string>; context?: string } {
  const originRef: Record<string, string> = {
    agent: 'dsh',
    session_id: input.sessionId,
    tool_use_id: input.callId,
  };
  if (input.cwd) originRef.cwd = input.cwd;
  return {
    prompt: input.toolArguments,
    originRef,
    ...(input.cwd ? { context: `Working directory: ${input.cwd}` } : {}),
  };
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

export interface ToolQuestionEntry {
  /** Host question id (DeepSeek Harness answers echo these ids). */
  id?: string;
  text: string;
}

function questionEntryFromItem(entry: unknown): ToolQuestionEntry | null {
  const item = asRecord(entry);
  if (!item) return null;
  const text = (stringField(item, 'question') ?? stringField(item, 'text'))?.trim();
  if (!text) return null;
  const id = stringField(item, 'id')?.trim();
  return { ...(id ? { id } : {}), text };
}

/** Questions carried by an ask-user tool input, including DSH question ids. */
export function questionEntriesFromToolInput(toolInput: unknown): ToolQuestionEntry[] {
  const input = normalizeToolInput(toolInput);
  if (typeof input === 'string') return input.trim() ? [{ text: input.trim() }] : [];
  const record = asRecord(input);
  if (!record) return [];
  if (Array.isArray(record.questions)) {
    return record.questions
      .map(questionEntryFromItem)
      .filter((entry): entry is ToolQuestionEntry => entry !== null);
  }
  const single = questionEntryFromItem(record);
  return single ? [single] : [];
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

interface StructuredAskAnswers {
  byId: Map<string, string>;
  byQuestion: Map<string, string>;
  present: boolean;
}

function emptyStructuredAnswers(): StructuredAskAnswers {
  return { byId: new Map(), byQuestion: new Map(), present: false };
}

/** Answer text from one structured answer item: label(s), custom text, or both. */
function answerTextFromStructuredItem(item: Record<string, unknown>): string {
  const direct = (stringField(item, 'answer') ?? stringField(item, 'text'))?.trim();
  if (direct) return direct;
  const selected = Array.isArray(item.selected)
    ? item.selected
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter(Boolean)
    : [];
  const custom = typeof item.custom === 'string' ? item.custom.trim() : '';
  if (selected.length > 0 && custom) return `${selected.join(', ')} — ${custom}`;
  return selected.join(', ') || custom;
}

function collectStructuredAnswers(value: unknown, out: StructuredAskAnswers, depth = 0): void {
  if (depth > 6) return;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        collectStructuredAnswers(JSON.parse(trimmed) as unknown, out, depth + 1);
      } catch {
        /* plain text, handled by the quoted-pair extraction */
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectStructuredAnswers(entry, out, depth + 1);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  const answers = record.answers;
  if (Array.isArray(answers)) {
    for (const entry of answers) {
      const item = asRecord(entry);
      if (!item) continue;
      out.present = true;
      const text = answerTextFromStructuredItem(item);
      const id = stringField(item, 'id')?.trim();
      const question = (stringField(item, 'question') ?? stringField(item, 'header'))?.trim();
      if (id && text) out.byId.set(id, text);
      if (question && text) out.byQuestion.set(question, text);
    }
  } else {
    const map = asRecord(answers);
    if (map) {
      out.present = true;
      for (const [question, answer] of Object.entries(map)) {
        const text =
          typeof answer === 'string'
            ? answer.trim()
            : Array.isArray(answer)
              ? answer
                  .filter((value): value is string => typeof value === 'string')
                  .join(', ')
                  .trim()
              : '';
        if (question.trim() && text) out.byQuestion.set(question.trim(), text);
      }
    }
  }
  const question = stringField(record, 'question');
  const answer = stringField(record, 'answer');
  if (question && answer) {
    out.present = true;
    out.byQuestion.set(question, answer);
  }
  for (const key of ['message', 'content', 'output', 'result', 'text']) {
    if (key in record) collectStructuredAnswers(record[key], out, depth + 1);
  }
}

/** Quoted `"Q"="A"` pairs from a plain-text tool result. */
function extractQuotedAnswerPairs(response: unknown): Map<string, string> {
  const pairs = new Map<string, string>();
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
  return pairs;
}

/**
 * DeepSeek Harness's timed mode returns `{"pending":true,...}` while the
 * question stays answerable; that is not a person's answer.
 */
function responseIsPending(response: unknown): boolean {
  let pending = false;
  const visit = (value: unknown, depth = 0): void => {
    if (pending || depth > 6) return;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          visit(JSON.parse(trimmed) as unknown, depth + 1);
        } catch {
          /* plain text */
        }
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    const record = asRecord(value);
    if (!record) return;
    if (record.pending === true) {
      pending = true;
      return;
    }
    for (const key of ['message', 'content', 'output', 'result', 'text']) {
      if (key in record) visit(record[key], depth + 1);
    }
  };
  visit(response);
  return pending;
}

function genericResponseText(response: unknown): string | null {
  const texts: string[] = [];
  collectText(response, texts);
  const text = texts.join('\n').trim();
  if (!text) return null;
  return text.length > MAX_CAPTURE_TEXT_LENGTH ? text.slice(0, MAX_CAPTURE_TEXT_LENGTH) : text;
}

/** Body for `POST /v1/projects/:id/questions/captured` from a `tool/result` event. */
export function buildCapturedQuestionBody(input: {
  sessionId: string;
  callId: string;
  toolInput: unknown;
  response: unknown;
  cwd?: string;
}): Record<string, unknown> | null {
  const sessionId = input.sessionId.trim();
  const callId = input.callId.trim();
  if (!sessionId || !callId || responseIsPending(input.response)) return null;
  const toolInput = normalizeToolInput(input.toolInput);
  const entries = questionEntriesFromToolInput(toolInput);
  const structured = emptyStructuredAnswers();
  collectStructuredAnswers(input.response, structured);

  const valueFor = (entry: ToolQuestionEntry): string | undefined => {
    if (entry.id) {
      const byId = structured.byId.get(entry.id);
      if (byId) return byId;
    }
    const byQuestion =
      structured.byQuestion.get(entry.text) ?? structured.byQuestion.get(entry.text.trim());
    if (byQuestion) return byQuestion;
    if (entries.length === 1) {
      if (structured.byId.size === 1) return [...structured.byId.values()][0];
      if (structured.byQuestion.size === 1) return [...structured.byQuestion.values()][0];
    }
    return undefined;
  };

  let answer: Record<string, unknown> | null = null;
  if (entries.length === 1) {
    const entry = entries[0]!;
    let value = valueFor(entry);
    // Only a result without structured answers falls back to quoted pairs or
    // raw text; a structured answer with an empty item means the person skipped
    // it, which must not be captured as an answer.
    if (!value && !structured.present) {
      const quoted = extractQuotedAnswerPairs(input.response);
      const matched =
        quoted.get(entry.text) ??
        quoted.get(entry.text.trim()) ??
        (quoted.size === 1 ? [...quoted.values()][0] : undefined);
      value = matched ?? genericResponseText(input.response) ?? undefined;
    }
    if (value) answer = { text: value };
  } else if (entries.length > 1) {
    const items: { index: number; selected: string[]; text: string }[] = [];
    let complete = true;
    entries.forEach((entry, index) => {
      const value = valueFor(entry);
      if (!value) {
        complete = false;
        return;
      }
      items.push({ index, selected: [], text: value });
    });
    if (complete && items.length === entries.length) answer = { items };
  }
  if (!answer) return null;

  const originRef: Record<string, string> = {
    agent: 'dsh',
    session_id: sessionId,
    tool_use_id: callId,
  };
  if (input.cwd) originRef.cwd = input.cwd;
  return {
    external_key: `ask:dsh:${sessionId}:${callId}`,
    prompt: toolInput,
    origin: 'ask_tool',
    origin_ref: originRef,
    answer,
  };
}

/** Call id carried by a DSH `tool/result` event's message. */
export function callIdFromToolResultEvent(eventData: unknown): string | undefined {
  const message = recordField(eventData, 'message');
  return (
    stringField(message, 'toolCallId') ??
    stringField(recordField(message, 'source'), 'callId') ??
    undefined
  );
}

/** Whether a `tool/result` event represents a failed tool call, never a person's answer. */
export function isFailedToolResult(eventData: unknown): boolean {
  const record = asRecord(eventData);
  const message = recordField(eventData, 'message');
  return record?.error !== undefined || message?.isError === true;
}

export interface PendingAskQuestion {
  sessionId: string;
  callId: string;
  toolName: string;
  toolArguments: unknown;
  cwd?: string;
}

/**
 * Remember ask-user calls whose question fell through to the person, so the
 * matching `tool/result` event can capture the person's answer.
 */
export class PendingAskQuestions {
  private readonly byKey = new Map<string, PendingAskQuestion>();

  private key(sessionId: string, callId: string): string {
    return `${sessionId}\u0000${callId}`;
  }

  remember(entry: PendingAskQuestion): void {
    this.byKey.set(this.key(entry.sessionId, entry.callId), entry);
    while (this.byKey.size > MAX_PENDING_QUESTIONS) {
      const oldest = this.byKey.keys().next().value;
      if (oldest === undefined) break;
      this.byKey.delete(oldest);
    }
  }

  take(sessionId: string, callId: string): PendingAskQuestion | undefined {
    const key = this.key(sessionId, callId);
    const entry = this.byKey.get(key);
    this.byKey.delete(key);
    return entry;
  }

  forget(sessionId: string, callId: string): void {
    this.byKey.delete(this.key(sessionId, callId));
  }
}
