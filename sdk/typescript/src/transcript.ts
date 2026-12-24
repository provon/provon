import type { TranscriptEntry, UserMessageSource } from './types.js';

/** 构造一条 user transcript 条目，默认来源为 root_user。 */
export function userMessage(
  text: string,
  options: { id?: string; source?: UserMessageSource } = {},
): TranscriptEntry {
  return {
    kind: 'user',
    source: options.source ?? 'root_user',
    text,
    ...(options.id !== undefined ? { id: options.id } : {}),
  };
}

/** 构造一条 assistant transcript 条目。 */
export function assistantMessage(text: string, options: { id?: string } = {}): TranscriptEntry {
  return {
    kind: 'assistant',
    text,
    ...(options.id !== undefined ? { id: options.id } : {}),
  };
}
