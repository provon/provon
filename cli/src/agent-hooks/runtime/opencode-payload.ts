// Normalize OpenCode's server message shape into the generic JSONL records the
// transcript projector understands.
//
// OpenCode's current SDK represents a message as `{ info, parts[] }`; raw
// `{ role, content }` records are also accepted for direct payloads and tests.

/* eslint-disable @typescript-eslint/no-explicit-any */

export function normalizeOpencodeMessages(input: unknown): Record<string, unknown>[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((item) => normalizeMessage(item));
}

function normalizeMessage(item: unknown): Record<string, unknown>[] {
  if (!item || typeof item !== 'object') return [];
  const record = item as Record<string, any>;

  if (record.info && typeof record.info === 'object' && Array.isArray(record.parts)) {
    return [normalizePair(record.info as Record<string, any>, record.parts as unknown[])];
  }

  if (typeof record.role === 'string' && hasContent(record)) {
    return [toTranscriptRecord(record)];
  }

  if (record.message && typeof record.message === 'object') {
    const message = record.message as Record<string, any>;
    if (typeof message.role === 'string' && hasContent(message)) {
      return [toTranscriptRecord({ ...message, ...pickIdentity(record) })];
    }
  }

  return [];
}

function normalizePair(info: Record<string, any>, parts: unknown[]): Record<string, unknown> {
  const text: string[] = [];
  const toolEvidence: string[] = [];

  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    const value = part as Record<string, any>;
    if (value.type === 'text' && typeof value.text === 'string') {
      text.push(value.text);
      continue;
    }
    const toolName = value.tool ?? value.toolName ?? value.name;
    if (toolName || value.type === 'tool') {
      toolEvidence.push(formatToolPart(value, String(toolName ?? 'tool')));
    }
  }

  const content = [...text, ...toolEvidence].filter(Boolean).join('\n');
  return toTranscriptRecord({
    id: info.id,
    role: info.role ?? 'assistant',
    sessionId: info.sessionID ?? info.sessionId ?? info.conversationID,
    timestamp: info.time?.created ?? info.createdAt ?? info.created_at,
    content,
  });
}

function toTranscriptRecord(record: Record<string, unknown>): Record<string, unknown> {
  const role = typeof record.role === 'string' ? record.role : 'assistant';
  const content = record.content ?? record.text ?? record.message;
  return {
    ...record,
    type: role,
    role,
    ...(record.id ? { uuid: record.id } : {}),
    message: { role, content },
    content,
  };
}

function formatToolPart(part: Record<string, any>, toolName: string): string {
  const state = part.state && typeof part.state === 'object' ? part.state : part;
  const input = state.input ?? part.input ?? part.args;
  const output = state.output ?? part.output ?? part.result;
  const status = state.status ?? part.status;
  const sections = [`[opencode:${toolName}]`];
  if (status) sections.push(`status=${String(status)}`);
  if (input !== undefined) sections.push(`input=${safeJson(input)}`);
  if (output !== undefined) sections.push(`output=${safeJson(output)}`);
  return sections.join(' ');
}

function safeJson(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function hasContent(record: Record<string, unknown>): boolean {
  return (
    typeof record.content === 'string' ||
    Array.isArray(record.content) ||
    typeof record.text === 'string' ||
    typeof record.message === 'string'
  );
}

function pickIdentity(record: Record<string, any>): Record<string, unknown> {
  return {
    ...(record.id ? { id: record.id } : {}),
    ...(record.sessionID ? { sessionId: record.sessionID } : {}),
    ...(record.sessionId ? { sessionId: record.sessionId } : {}),
  };
}
