import { parseObject } from '../http/json.js';

export function parseOpenAIToolArguments(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    const parsed = parseObject(value);
    return Object.keys(parsed).length > 0 ? parsed : { value };
  }
  return parseObject(value);
}

export function parseDataUri(value: string): { mimeType: string; data: string } | null {
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(value);
  if (!match) return null;
  return { mimeType: match[1]!, data: match[2]! };
}
