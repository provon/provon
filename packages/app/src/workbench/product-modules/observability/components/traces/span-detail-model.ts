/**
 * Pure view-model for the Span detail pane (right side of the trace detail).
 *
 * Holds the input/output/metadata section model, the preview-extraction rules
 * that pull a span's human-readable payload out of gen_ai/attributes, the
 * message-array coercion used by the message renderer, status presentation and
 * the conversation/user entity link helpers. No DOM, no Svelte.
 */
import type { JsonValue, OTelSpan } from '@provon/telemetry-schema';
import CircleCheck from '@lucide/svelte/icons/circle-check';
import CircleAlert from '@lucide/svelte/icons/circle-alert';
import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
import { firstPresent, spanAttributeValue } from './span-tree-model';

export type DetailSection = 'input' | 'output' | 'metadata';
export type DataPresentationMode = 'formatted' | 'json';
export const DETAIL_SECTIONS: DetailSection[] = ['input', 'output', 'metadata'];

export interface SpanStatusPresentation {
  icon: typeof CircleCheck;
  label: string;
  toneClass: string;
}

export function spanStatusInfo(status: OTelSpan['status'] | null): SpanStatusPresentation | null {
  if (status === 'ERROR') {
    return { icon: CircleAlert, label: 'Error', toneClass: 'text-destructive' };
  }
  if (status === 'OK') {
    return { icon: CircleCheck, label: 'OK', toneClass: 'text-success' };
  }
  return null;
}

export function extractSpanInput(span: OTelSpan): unknown | null {
  return firstPreviewValue([
    span.gen_ai?.tool.call_arguments,
    span.attributes['gen_ai.tool.call.arguments'],
    span.gen_ai?.retrieval.query_text,
    span.attributes['gen_ai.retrieval.query.text'],
    span.gen_ai?.content.input_messages,
    span.attributes['gen_ai.input.messages'],
    span.attributes['gen_ai.request.prompt'],
    span.attributes['gen_ai.prompt'],
    span.attributes['input'],
    span.attributes['prompt'],
    span.attributes['llm.input'],
    span.gen_ai?.content.system_instructions,
    span.attributes['gen_ai.system_instructions'],
  ]);
}

export function extractSpanToolDefinitions(span: OTelSpan, input: unknown): unknown | null {
  const explicitDefinitions = firstPreviewValue([
    span.gen_ai?.content.tool_definitions,
    span.attributes['gen_ai.tool.definitions'],
  ]);
  if (explicitDefinitions !== null) return explicitDefinitions;

  const embeddedDefinitions = asMessageArray(input).flatMap((message) => {
    if (!message || typeof message !== 'object') return [];
    const record = message as Record<string, unknown>;
    const definitions = record['tools'] ?? record['tool_definitions'];
    if (Array.isArray(definitions)) return definitions;
    return definitions === null || definitions === undefined ? [] : [definitions];
  });
  return normalizePreviewValue(embeddedDefinitions);
}

export function extractSpanOutput(span: OTelSpan): unknown | null {
  return firstPreviewValue([
    span.gen_ai?.tool.call_result,
    span.attributes['gen_ai.tool.call.result'],
    span.gen_ai?.retrieval.documents,
    span.attributes['gen_ai.retrieval.documents'],
    span.gen_ai?.content.output_messages,
    span.attributes['gen_ai.output.messages'],
    span.attributes['gen_ai.response.completion'],
    span.attributes['gen_ai.completion'],
    span.attributes['output'],
    span.attributes['completion'],
    span.attributes['response'],
    span.attributes['llm.output'],
    span.status === 'ERROR'
      ? span.events.find((event) => event.name === 'exception')?.attributes['exception.message']
      : null,
  ]);
}

function firstPreviewValue(values: unknown[]): unknown | null {
  for (const value of values) {
    const previewValue = normalizePreviewValue(value);
    if (previewValue !== null) return previewValue;
  }
  return null;
}

function normalizePreviewValue(value: unknown): unknown | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.trim().length > 0 ? value : null;
  if (Array.isArray(value)) return value.length > 0 ? value : null;
  if (typeof value === 'object') return Object.keys(value).length > 0 ? value : null;
  return value;
}

export function isMessageLike(val: unknown): boolean {
  if (typeof val === 'string') {
    try {
      return isMessageLike(JSON.parse(val));
    } catch {
      return false;
    }
  }
  if (val === null || typeof val !== 'object') return false;
  if (Array.isArray(val)) return val.length > 0 && val.every(isMessageLike);
  return 'role' in val || 'content' in val || 'messages' in val || 'parts' in val;
}

interface MaybeMessagesEnvelope {
  messages?: unknown;
}

export function asMessageArray(val: unknown): unknown[] {
  if (typeof val === 'string') {
    try {
      val = JSON.parse(val);
    } catch {
      return [];
    }
  }
  if (Array.isArray(val)) return val;
  if (val && typeof val === 'object' && 'messages' in val) {
    const messages = (val as MaybeMessagesEnvelope).messages;
    if (Array.isArray(messages)) return messages;
  }
  if (val && typeof val === 'object') return [val];
  return [];
}

/** Coalesce the conversation/user identity carried by a span. */
export function spanEntityIds(span: OTelSpan | null): {
  userId: string | null;
  conversationId: string | null;
} {
  if (!span) return { userId: null, conversationId: null };
  return {
    userId: firstPresent([
      span.user?.id,
      span.user?.email,
      span.user_id,
      spanAttributeValue(span, ['user.id', 'enduser.id', 'session.user_id']),
    ]),
    conversationId: firstPresent([span.conversation_id, span.gen_ai?.conversation_id]),
  };
}

export function isPlaceholderEntity(value: string | null | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return (
    !normalized ||
    normalized === '—' ||
    normalized === 'anonymous' ||
    normalized === 'anonymous / uninstrumented' ||
    normalized === 'unlinked'
  );
}

export function entityHref(
  kind: 'conversation' | 'user',
  value: string | null | undefined,
  projectSlug: string | null,
): string | null {
  const text = value?.trim();
  if (!text || isPlaceholderEntity(text)) return null;
  if (!projectSlug) {
    return `/${kind === 'conversation' ? 'conversations' : 'users'}/${encodeURIComponent(text)}`;
  }
  return kind === 'conversation'
    ? workspaceProjectRoutes.conversations(projectSlug, text)
    : workspaceProjectRoutes.users(projectSlug, text);
}

export function asText(value: JsonValue | unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}
