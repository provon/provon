import type { JsonValue } from '@provon/telemetry-schema';

export function isMessagePrefix(
  prefix: readonly JsonValue[],
  value: readonly JsonValue[],
): boolean {
  return (
    prefix.length <= value.length && prefix.every((item, index) => messageEqual(item, value[index]))
  );
}

/**
 * Returns the input introduced after a preceding inference, or `null` when the
 * later request cannot be proven to continue that inference transcript.
 *
 * Some Agent runtimes persist assistant text in the next request but represent
 * assistant tool-call outputs only through the matching `tool` result messages.
 * Those omitted tool-call messages still prove continuity when every call id has
 * a corresponding result in the later input, while the results themselves stay
 * in the returned delta for Trajectory display.
 */
export function continuationInputDelta(
  previousInput: readonly JsonValue[],
  previousOutput: readonly JsonValue[],
  laterInput: readonly JsonValue[],
): JsonValue[] | null {
  if (!isMessagePrefix(previousInput, laterInput)) return null;

  const suffix = laterInput.slice(previousInput.length);
  const resultIds = new Set(suffix.flatMap(toolResultIds));
  let consumed = 0;

  for (const output of previousOutput) {
    const callIds = toolCallIds(output);
    if (callIds.some((id) => !resultIds.has(id))) return null;

    if (hasVisibleMessageContent(output)) {
      if (!messageEqual(output, suffix[consumed])) return null;
      consumed += 1;
      continue;
    }

    if (callIds.length === 0) return null;
  }

  return suffix.slice(consumed);
}

/**
 * Input messages introduced by a later inference relative to a preceding one.
 *
 * When the later request provably continues the previous transcript, the exact
 * continuation delta is returned (see {@link continuationInputDelta}). Some
 * runtimes instead send a stateless request — the same system prompt plus only
 * the new user message — so the previous transcript is not a prefix. In that
 * case identical leading messages (typically the unchanged system prompt) are
 * already represented by the preceding step and are dropped from the delta.
 */
export function introducedInputMessages(
  previousInput: readonly JsonValue[],
  previousOutput: readonly JsonValue[],
  laterInput: readonly JsonValue[],
): JsonValue[] {
  const delta = continuationInputDelta(previousInput, previousOutput, laterInput);
  if (delta !== null) return delta;
  return laterInput.slice(sharedMessagePrefixLength(previousInput, laterInput));
}

function sharedMessagePrefixLength(
  left: readonly JsonValue[],
  right: readonly JsonValue[],
): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit) {
    const leftMessage = left[index];
    const rightMessage = right[index];
    if (
      leftMessage === undefined ||
      rightMessage === undefined ||
      !messageEqual(leftMessage, rightMessage)
    ) {
      break;
    }
    index += 1;
  }
  return index;
}

function messageEqual(left: JsonValue, right: JsonValue | undefined): boolean {
  if (right === undefined) return false;
  if (isMessageLike(left) && isMessageLike(right)) {
    return messageRole(left) === messageRole(right) && messageText(left) === messageText(right);
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

function hasVisibleMessageContent(message: JsonValue): boolean {
  return messageText(message).trim().length > 0;
}

function toolCallIds(message: JsonValue): string[] {
  if (!isMessageLike(message)) return [];
  const ids: string[] = [];
  for (const part of messageParts(message)) {
    if (!isRecord(part) || part['type'] !== 'tool_call') continue;
    const id = part['id'] ?? part['tool_call_id'];
    if (typeof id === 'string' && id.length > 0) ids.push(id);
  }
  return ids;
}

function toolResultIds(message: JsonValue): string[] {
  if (!isMessageLike(message) || messageRole(message) !== 'tool') return [];
  const id = message['tool_call_id'];
  return typeof id === 'string' && id.length > 0 ? [id] : [];
}

function messageParts(message: Record<string, JsonValue>): JsonValue[] {
  if (Array.isArray(message['parts'])) return message['parts'];
  if (Array.isArray(message['content'])) return message['content'];
  return [];
}

function messageRole(message: Record<string, JsonValue>): string | null {
  return typeof message['role'] === 'string' ? message['role'].toLowerCase() : null;
}

function messageText(value: JsonValue): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(messageText).filter(Boolean).join('\n');
  if (typeof value['content'] === 'string') return value['content'];
  if (Array.isArray(value['content']))
    return value['content'].map(messageText).filter(Boolean).join('\n');
  if (Array.isArray(value['parts']))
    return value['parts'].map(messageText).filter(Boolean).join('\n');
  return typeof value['text'] === 'string' ? value['text'] : '';
}

function isMessageLike(value: JsonValue): value is Record<string, JsonValue> {
  return isRecord(value) && ('role' in value || 'content' in value || 'parts' in value);
}

function isRecord(value: JsonValue): value is Record<string, JsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
