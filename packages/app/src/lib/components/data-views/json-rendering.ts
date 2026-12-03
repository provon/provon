import { prettyJson } from '$lib/utils/format';
import { EMPTY_TABLE_VALUE } from './cell-renderers';

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type ParsedJsonContent =
  | { kind: 'empty'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'json'; value: JsonValue };

export function sourcePreviewText(raw: string | null | undefined): string {
  if (!raw) return EMPTY_TABLE_VALUE;
  return raw.trim() || EMPTY_TABLE_VALUE;
}

export function parseJsonContent(text: string): ParsedJsonContent {
  if (text === EMPTY_TABLE_VALUE) {
    return { kind: 'empty', text };
  }

  try {
    return { kind: 'json', value: JSON.parse(text) as JsonValue };
  } catch {
    return { kind: 'text', text };
  }
}

export function formatJsonSource(source: unknown): string {
  const rendered = source === undefined ? EMPTY_TABLE_VALUE : prettyJson(source);
  return typeof rendered === 'string' ? rendered : String(rendered);
}

export function formattedJsonContent(content: ParsedJsonContent): string {
  return content.kind === 'json' ? JSON.stringify(content.value, null, 2) : content.text;
}

export function isJsonObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function hasContainerNode(value: JsonValue): boolean {
  return (
    (Array.isArray(value) && value.length > 0) ||
    (isJsonObject(value) && Object.keys(value).length > 0)
  );
}

export function itemLabel(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

export function keyLabel(count: number): string {
  return `${count} ${count === 1 ? 'key' : 'keys'}`;
}

export function rootKind(value: JsonValue): string {
  if (Array.isArray(value)) return 'Array';
  if (isJsonObject(value)) return 'Object';
  if (value === null) return 'Null';
  return typeof value === 'string' ? 'String' : typeof value === 'number' ? 'Number' : 'Boolean';
}

export function rootShape(value: JsonValue): string {
  if (Array.isArray(value)) return itemLabel(value.length);
  if (isJsonObject(value)) return keyLabel(Object.keys(value).length);
  if (typeof value === 'string') return characterLabel(value.length);
  return String(value);
}

export function summaryMeta(content: ParsedJsonContent, sourceText: string): string {
  if (content.kind === 'json') {
    return `${rootKind(content.value)} · ${rootShape(content.value)} · ${characterLabel(sourceText.length)}`;
  }

  if (content.kind === 'empty') return 'Empty';
  return `Text · ${characterLabel(sourceText.length)}`;
}

export function characterLabel(count: number): string {
  return `${count} ${count === 1 ? 'char' : 'chars'}`;
}
