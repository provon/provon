const MIN_PROMPT_CHARS = 8;
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(isRecord)
    .filter((part) => part.type === undefined || part.type === 'text')
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();
}

/**
 * Extracts the system instruction text from a Chat Completions `messages`
 * body or a Responses API `input` item list. Returns null when the request
 * carries no usable system prompt, in which case the rule cannot evaluate.
 */
export function extractSystemPromptText(
  body: Record<string, unknown> | null | undefined,
): string | null {
  if (!body) return null;
  const items: unknown[] = Array.isArray(body.messages)
    ? body.messages
    : Array.isArray(body.input)
      ? body.input
      : [];
  const blocks = items
    .filter(isRecord)
    .filter((item) => item.role === 'system')
    .map((item) => textContent(item.content))
    .filter((text) => text.trim().length > 0);
  if (blocks.length === 0) return null;
  const joined = blocks.join('\n').trim();
  return joined.length >= MIN_PROMPT_CHARS ? joined : null;
}
