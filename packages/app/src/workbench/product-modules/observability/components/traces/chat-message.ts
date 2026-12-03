import {
  asTraceAttachmentReference,
  attachmentSourceFromBase64Content,
  summarizeDataUriAttachment,
} from './trace-attachments';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool' | string;

export type ChatPart =
  | { kind: 'text'; content: string }
  | { kind: 'reasoning'; content: string }
  | {
      kind: 'image';
      src: string | null;
      mimeType?: string;
      fileId?: string;
      sizeBytes?: number;
      label?: string;
      contentHash?: string;
      blobKey?: string;
    }
  | { kind: 'media'; modality?: string; mimeType?: string; src?: string; fileId?: string }
  | { kind: 'tool_call'; id?: string; name?: string; args: unknown }
  | { kind: 'tool_call_response'; id?: string; result: unknown }
  | { kind: 'unknown'; raw: unknown };

export interface ToolCallContext {
  id: string;
  name: string | null;
  args: unknown;
}

export interface ChatMessage {
  role: ChatRole;
  parts: ChatPart[];
  finishReason?: string;
  tools?: ToolDefinition[];
  name?: string;
  raw: unknown;
}

export interface ToolDefinition {
  name: string;
  type?: string;
  description?: string;
  parameters?: unknown;
  raw: unknown;
}

export interface ToolParameterDefinition {
  name: string;
  required: boolean;
  type: string;
  description: string | null;
  itemType: string | null;
  enumValues: unknown[] | null;
  defaultValue: unknown;
  hasDefault: boolean;
}

export function toolCallContextById(
  messages: readonly unknown[],
): ReadonlyMap<string, ToolCallContext> {
  const contexts = new Map<string, ToolCallContext>();
  for (const message of messages) {
    for (const part of normalizeMessage(message).parts) {
      if (part.kind !== 'tool_call' || !part.id) continue;
      contexts.set(part.id, {
        id: part.id,
        name: part.name ?? null,
        args: part.args,
      });
    }
  }
  return contexts;
}

export function normalizeMessages(value: unknown[] | null | undefined): ChatMessage[] {
  if (!value || value.length === 0) return [];
  return value.map((entry) => normalizeMessage(entry));
}

export function normalizeMessage(entry: unknown): ChatMessage {
  if (!entry || typeof entry !== 'object') {
    return {
      role: 'assistant',
      parts: [{ kind: 'text', content: String(entry ?? '') }],
      raw: entry,
    };
  }
  const obj = entry as Record<string, unknown>;
  const role = typeof obj['role'] === 'string' ? (obj['role'] as ChatRole) : 'assistant';
  const finishReason =
    typeof obj['finish_reason'] === 'string' ? (obj['finish_reason'] as string) : undefined;
  const name = firstString(obj['name']);

  const parts: ChatPart[] = [];
  const reasoningPart = normalizeReasoningPart(obj);
  if (reasoningPart) parts.push(reasoningPart);

  const partsRaw = obj['parts'];
  if (Array.isArray(partsRaw)) {
    if (role === 'tool') {
      parts.push({
        kind: 'tool_call_response',
        id: firstString(obj['tool_call_id'], obj['tool_use_id'], obj['id'], obj['call_id']),
        result: toolResultFromParts(partsRaw),
      });
    } else {
      parts.push(...partsRaw.map(normalizePart));
    }
  } else {
    const content = obj['content'];
    if (role === 'tool' && content !== undefined) {
      parts.push({
        kind: 'tool_call_response',
        id: firstString(obj['tool_call_id'], obj['tool_use_id'], obj['id'], obj['call_id']),
        result: content,
      });
    } else if (typeof content === 'string') {
      parts.push({ kind: 'text', content });
    } else if (Array.isArray(content)) {
      parts.push(...content.map(normalizePart));
    } else if (content !== undefined && content !== null) {
      parts.push({ kind: 'unknown', raw: content });
    }
  }

  const toolCalls = obj['tool_calls'];
  if (Array.isArray(toolCalls)) {
    parts.push(...toolCalls.map(normalizeToolCallPart));
  }
  if (obj['tool_call']) {
    parts.push(normalizeToolCallPart(obj['tool_call']));
  }
  if (obj['function_call']) {
    parts.push(normalizeToolCallPart(obj['function_call']));
  }

  if (parts.length === 0) {
    if (role === 'tool') {
      parts.push({
        kind: 'tool_call_response',
        id: firstString(obj['tool_call_id'], obj['tool_use_id'], obj['id'], obj['call_id']),
        result: obj,
      });
    } else {
      parts.push({ kind: 'unknown', raw: entry });
    }
  }

  const tools = parseToolDefinitions(obj['tools'] ?? obj['tool_definitions']);

  return {
    role,
    finishReason,
    name,
    parts,
    tools: tools.length > 0 ? tools : undefined,
    raw: entry,
  };
}

export function normalizePart(part: unknown): ChatPart {
  if (typeof part === 'string') {
    return { kind: 'text', content: part };
  }
  if (!part || typeof part !== 'object') {
    return { kind: 'unknown', raw: part };
  }
  const obj = part as Record<string, unknown>;
  const type = String(obj['type'] ?? '').toLowerCase();

  if (
    type === 'text' ||
    type === 'input_text' ||
    type === 'output_text' ||
    (typeof obj['content'] === 'string' && !type)
  ) {
    return { kind: 'text', content: String(obj['content'] ?? obj['text'] ?? '') };
  }
  if (type === 'reasoning' || type === 'thinking') {
    return {
      kind: 'reasoning',
      content: String(obj['content'] ?? obj['text'] ?? obj['thinking'] ?? ''),
    };
  }
  if (type === 'image_url' || type === 'input_image' || type === 'image') {
    const imageUrl = obj['image_url'];
    const source = obj['source'];
    const imageUrlObj =
      imageUrl && typeof imageUrl === 'object' && !Array.isArray(imageUrl)
        ? (imageUrl as Record<string, unknown>)
        : null;
    const sourceObj =
      source && typeof source === 'object' && !Array.isArray(source)
        ? (source as Record<string, unknown>)
        : null;
    const mimeType = firstString(
      obj['mime_type'],
      obj['media_type'],
      imageUrlObj?.['mime_type'],
      imageUrlObj?.['media_type'],
      sourceObj?.['mime_type'],
      sourceObj?.['media_type'],
    );
    const fileId = firstString(obj['file_id'], imageUrlObj?.['file_id'], sourceObj?.['file_id']);
    const src =
      firstString(
        typeof imageUrl === 'string' ? imageUrl : null,
        obj['url'],
        obj['uri'],
        imageUrlObj?.['url'],
        imageUrlObj?.['uri'],
        sourceObj?.['url'],
        sourceObj?.['uri'],
      ) ?? imageDataUri(sourceObj, mimeType);
    const traceAttachment = asTraceAttachmentReference(imageUrlObj?.['url'] ?? imageUrl ?? source);
    if (traceAttachment) {
      const attachment = traceAttachment.trace_attachment;
      return {
        kind: 'image',
        src: null,
        mimeType: attachment.mimeType,
        fileId,
        sizeBytes: attachment.sizeBytes,
        label: `stored attachment (${attachment.mimeType})`,
        contentHash: attachment.contentHash,
        blobKey: attachment.blobKey,
      };
    }
    const base64Summary = src ? summarizeDataUriAttachment(src) : null;
    if (base64Summary) {
      return {
        kind: 'image',
        src: null,
        mimeType: base64Summary.mimeType,
        fileId,
        sizeBytes: base64Summary.sizeBytes,
        label: base64Summary.label,
      };
    }

    return { kind: 'image', src, mimeType, fileId };
  }
  if (type === 'tool_call' || type === 'tool_use' || type === 'function_call') {
    return normalizeToolCallPart(obj);
  }
  if (type === 'tool_call_response' || type === 'tool_result' || type === 'function_call_output') {
    return {
      kind: 'tool_call_response',
      id: firstString(obj['id'], obj['tool_call_id'], obj['tool_use_id'], obj['call_id']),
      result: obj['result'] ?? obj['content'] ?? obj['output'] ?? obj,
    };
  }
  if (type === 'blob' || type === 'uri' || type === 'file') {
    const modality = typeof obj['modality'] === 'string' ? (obj['modality'] as string) : undefined;
    const mimeType =
      typeof obj['mime_type'] === 'string' ? (obj['mime_type'] as string) : undefined;
    const fileId = typeof obj['file_id'] === 'string' ? (obj['file_id'] as string) : undefined;
    const isImage =
      modality === 'image' || (typeof mimeType === 'string' && mimeType.startsWith('image/'));

    let src: string | null = null;
    let base64Summary: ReturnType<typeof attachmentSourceFromBase64Content> | null = null;
    if (type === 'uri' && typeof obj['uri'] === 'string') {
      src = obj['uri'] as string;
    } else if (type === 'blob' && typeof obj['content'] === 'string') {
      base64Summary = attachmentSourceFromBase64Content(
        obj['content'],
        mimeType ?? 'application/octet-stream',
      );
    }

    if (isImage) {
      if (base64Summary) {
        return {
          kind: 'image',
          src: null,
          mimeType: base64Summary.mimeType,
          fileId,
          sizeBytes: base64Summary.sizeBytes,
          label: base64Summary.label,
        };
      }
      return { kind: 'image', src, mimeType, fileId };
    }
    return {
      kind: 'media',
      modality,
      mimeType,
      src: src ?? base64Summary?.label,
      fileId,
    };
  }
  return { kind: 'unknown', raw: part };
}

export function parseToolDefinitions(value: unknown): ToolDefinition[] {
  const entries = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
  return entries
    .map((entry): ToolDefinition | null => {
      if (!entry || typeof entry !== 'object') return null;
      const obj = entry as Record<string, unknown>;
      const fn =
        obj['function'] && typeof obj['function'] === 'object'
          ? (obj['function'] as Record<string, unknown>)
          : obj;
      const name = typeof fn['name'] === 'string' ? (fn['name'] as string) : null;
      if (!name) return null;
      return {
        name,
        type: typeof obj['type'] === 'string' ? (obj['type'] as string) : undefined,
        description:
          typeof fn['description'] === 'string' ? (fn['description'] as string) : undefined,
        parameters: fn['parameters'] ?? fn['input_schema'] ?? fn['schema'] ?? null,
        raw: entry,
      };
    })
    .filter((tool): tool is ToolDefinition => tool !== null);
}

export function toolParameterDefinitions(tool: ToolDefinition): ToolParameterDefinition[] {
  const schema = objectValue(tool.parameters);
  const properties = objectValue(schema?.['properties']);
  if (!properties) return [];

  const required = new Set(
    Array.isArray(schema?.['required'])
      ? schema.required.filter((name): name is string => typeof name === 'string')
      : [],
  );

  return Object.entries(properties).map(([name, value]) => {
    const property = objectValue(value) ?? {};
    const items = objectValue(property['items']);
    return {
      name,
      required: required.has(name),
      type: schemaType(property),
      description: typeof property['description'] === 'string' ? property['description'] : null,
      itemType: items ? schemaType(items) : null,
      enumValues: Array.isArray(property['enum']) ? property['enum'] : null,
      defaultValue: property['default'],
      hasDefault: Object.prototype.hasOwnProperty.call(property, 'default'),
    };
  });
}

export function toolDefinitionPreview(tool: ToolDefinition): string {
  const parameters = toolParameterDefinitions(tool);
  const visibleParameters = parameters.slice(0, 4).map((parameter) => {
    const type = parameter.itemType ? `${parameter.type}<${parameter.itemType}>` : parameter.type;
    return `${parameter.name}${parameter.required ? '*' : ''}: ${type}`;
  });
  if (parameters.length > visibleParameters.length) {
    visibleParameters.push(`+${parameters.length - visibleParameters.length} more`);
  }

  const signature = visibleParameters.join(', ');
  const description = tool.description ? normalizePreviewWhitespace(tool.description) : '';
  return [signature, description].filter(Boolean).join(' · ') || 'No parameter details';
}

export function chatMessagePreview(
  message: ChatMessage,
  toolContext: ToolCallContext | null = null,
): string {
  const previews: string[] = [];
  const text = partsToText(message.parts).replace(/\s+/g, ' ').trim();
  if (text) previews.push(text);

  for (const part of message.parts) {
    if (part.kind === 'tool_call') {
      previews.push(
        [part.name ?? 'Tool call', compactValuePreview(part.args, 140)].filter(Boolean).join(' · '),
      );
    } else if (part.kind === 'tool_call_response') {
      const call = toolContext?.id === part.id ? toolContext : null;
      previews.push(
        [
          call?.name ?? 'Tool result',
          call ? compactValuePreview(call.args, 110) : '',
          `result: ${compactValuePreview(part.result, 140)}`,
        ]
          .filter(Boolean)
          .join(' · '),
      );
    } else if (part.kind === 'image') {
      previews.push(part.label ?? part.fileId ?? 'Image');
    } else if (part.kind === 'media') {
      previews.push(part.modality ?? part.mimeType ?? 'Media');
    }
  }

  return truncatePreview(previews.join(' | '), 260) || 'Structured content';
}

export function compactValuePreview(value: unknown, maxLength = 160): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string')
    return truncatePreview(normalizePreviewWhitespace(value), maxLength);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, 2).map((item) => compactValuePreview(item, 64));
    if (value.length > 2) items.push(`+${value.length - 2} more`);
    return truncatePreview(items.filter(Boolean).join(', '), maxLength);
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    const fields = entries.slice(0, 3).map(([key, entry]) => {
      const preview = compactValuePreview(entry, 80);
      return preview ? `${key}: ${preview}` : key;
    });
    if (entries.length > 3) fields.push(`+${entries.length - 3} more`);
    return truncatePreview(fields.join(' · '), maxLength);
  }
  return truncatePreview(normalizePreviewWhitespace(String(value)), maxLength);
}

function normalizePreviewWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function truncatePreview(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function messageKey(message: ChatMessage): string {
  return `${message.role}:${message.parts.map(partKey).join('|')}`;
}

export function partsToText(parts: ChatPart[]): string {
  return parts
    .map((part) => {
      if (part.kind === 'text') return part.content;
      if (part.kind === 'reasoning') return part.content;
      return '';
    })
    .join('\n')
    .trim();
}

export function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

function normalizeReasoningPart(obj: Record<string, unknown>): ChatPart | null {
  const reasoning = firstString(
    obj['reasoning_content'],
    obj['thinking_content'],
    obj['reasoning'],
    obj['thinking'],
  );
  return reasoning ? { kind: 'reasoning', content: reasoning } : null;
}

function toolResultFromParts(parts: readonly unknown[]): unknown {
  const normalized = parts.map(normalizePart);
  if (normalized.length === 1) {
    const [part] = normalized;
    if (part?.kind === 'text') return part.content;
    if (part?.kind === 'tool_call_response') return part.result;
  }
  return parts;
}

function normalizeToolCallPart(value: unknown): ChatPart {
  if (!value || typeof value !== 'object') {
    return { kind: 'tool_call', args: value ?? null };
  }
  const obj = value as Record<string, unknown>;
  const fn =
    obj['function'] && typeof obj['function'] === 'object' && !Array.isArray(obj['function'])
      ? (obj['function'] as Record<string, unknown>)
      : obj;
  return {
    kind: 'tool_call',
    id: firstString(obj['id'], obj['tool_call_id'], obj['call_id']),
    name: firstString(fn['name'], obj['name']),
    args: fn['arguments'] ?? obj['arguments'] ?? obj['args'] ?? obj['input'] ?? null,
  };
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function schemaType(schema: Record<string, unknown>): string {
  const explicitType = schema['type'];
  if (typeof explicitType === 'string') return explicitType;
  if (Array.isArray(explicitType)) {
    const values = explicitType.filter((value): value is string => typeof value === 'string');
    if (values.length > 0) return values.join(' | ');
  }

  const variants = Array.isArray(schema['anyOf'])
    ? schema['anyOf']
    : Array.isArray(schema['oneOf'])
      ? schema['oneOf']
      : [];
  const variantTypes = variants
    .map((variant) => objectValue(variant))
    .filter((variant): variant is Record<string, unknown> => variant !== null)
    .map(schemaType)
    .filter((type, index, values) => type !== 'unknown' && values.indexOf(type) === index);
  if (variantTypes.length > 0) return variantTypes.join(' | ');

  if (typeof schema['$ref'] === 'string') {
    return schema['$ref'].split('/').at(-1) || schema['$ref'];
  }
  if (objectValue(schema['properties'])) return 'object';
  if (schema['items'] !== undefined) return 'array';
  return 'unknown';
}

function partKey(part: ChatPart): string {
  if (part.kind === 'text' || part.kind === 'reasoning') {
    return `${part.kind}:${hashString(part.content)}`;
  }
  if (part.kind === 'image') {
    return `image:${part.src ?? ''}:${part.fileId ?? ''}:${part.mimeType ?? ''}`;
  }
  if (part.kind === 'media') {
    return `media:${part.modality ?? ''}:${part.src ?? ''}:${part.fileId ?? ''}:${part.mimeType ?? ''}`;
  }
  if (part.kind === 'tool_call') {
    return `tool_call:${part.id ?? ''}:${part.name ?? ''}:${hashUnknown(part.args)}`;
  }
  if (part.kind === 'tool_call_response') {
    return `tool_call_response:${part.id ?? ''}:${hashUnknown(part.result)}`;
  }
  return `unknown:${hashUnknown(part.raw)}`;
}

function hashUnknown(value: unknown): string {
  if (typeof value === 'string') return hashString(value);
  try {
    return hashString(JSON.stringify(value));
  } catch {
    return hashString(String(value));
  }
}

function hashString(value: string | undefined): string {
  const text = value ?? '';
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33) ^ text.charCodeAt(i);
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`;
}

function imageDataUri(
  source: Record<string, unknown> | null,
  mimeType: string | undefined,
): string | null {
  const data = firstString(source?.['data'], source?.['content']);
  if (!data) return null;
  return `data:${mimeType ?? 'application/octet-stream'};base64,${data}`;
}
