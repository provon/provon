import { parseObject, stringValue } from '../http/json.js';

/**
 * Reads an OpenAI message `content` field as plain text. A string content is
 * returned as-is; a parts array contributes only its `text` parts, which is how
 * every translated upstream carries system prompts and assistant text.
 */
export function openAIMessageContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => parseObject(part))
    .filter((part) => part.type === 'text')
    .map((part) => stringValue(part.text))
    .filter(Boolean)
    .join('');
}
