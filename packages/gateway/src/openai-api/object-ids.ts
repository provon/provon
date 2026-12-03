/**
 * Protocol response-object identity: when an upstream response omits an
 * object id, the gateway mints one using a fixed four-letter prefix per
 * protocol object.
 *
 * Every body is a hyphen-free UUIDv7 hex string and starts at offset 4, so
 * the body is sliced at a fixed position. Streamed message and tool-call
 * items no longer carry their array index in the prefix: the UUIDv7 body
 * already guarantees uniqueness and the index was never parsed back.
 */
import { v7, type Version7Options } from 'uuid';

/** Responses response id prefix (`gw` domain + `rp` entity). */
const RESPONSES_ID_PREFIX = 'gwrp';
/** Responses message item id prefix (`gw` domain + `ms` entity). */
const RESPONSES_MESSAGE_ID_PREFIX = 'gwms';
/** Tool call id prefix (`gw` domain + `tc` entity). */
const TOOL_CALL_ID_PREFIX = 'gwtc';
/** Responses function-call output item id prefix (`gw` domain + `fc` entity). */
const FUNCTION_CALL_ITEM_ID_PREFIX = 'gwfc';
/** OpenAI Chat Completion response id prefix (`gw` domain + `cc` entity). */
const CHAT_COMPLETION_ID_PREFIX = 'gwcc';
/** Anthropic tool-use block id prefix (`gw` domain + `tu` entity). */
const ANTHROPIC_TOOL_USE_ID_PREFIX = 'gwtu';

/** Mint a Responses response id; tests pass uuid options for a deterministic body. */
export function createGatewayResponsesId(options?: Version7Options): string {
  return `${RESPONSES_ID_PREFIX}${generatedBody(options)}`;
}

/** Mint a Responses message item id; tests pass uuid options for a deterministic body. */
export function createGatewayResponsesMessageId(options?: Version7Options): string {
  return `${RESPONSES_MESSAGE_ID_PREFIX}${generatedBody(options)}`;
}

/** Mint a streamed Responses message item id; tests pass uuid options for a deterministic body. */
export function createGatewayResponseMessageItemId(options?: Version7Options): string {
  return `${RESPONSES_MESSAGE_ID_PREFIX}${generatedBody(options)}`;
}

/** Mint a tool call id; tests pass uuid options for a deterministic body. */
export function createGatewayToolCallId(options?: Version7Options): string {
  return `${TOOL_CALL_ID_PREFIX}${generatedBody(options)}`;
}

/** Mint a Responses function-call item id; tests pass uuid options for a deterministic body. */
export function createGatewayFunctionCallItemId(options?: Version7Options): string {
  return `${FUNCTION_CALL_ITEM_ID_PREFIX}${generatedBody(options)}`;
}

/** Mint an OpenAI Chat Completion response id; tests pass uuid options for a deterministic body. */
export function createGatewayChatCompletionId(options?: Version7Options): string {
  return `${CHAT_COMPLETION_ID_PREFIX}${generatedBody(options)}`;
}

/** Mint an Anthropic tool-use block id; tests pass uuid options for a deterministic body. */
export function createGatewayAnthropicToolUseId(options?: Version7Options): string {
  return `${ANTHROPIC_TOOL_USE_ID_PREFIX}${generatedBody(options)}`;
}

/** Render a hyphen-free UUIDv7 hex body, using injected options when provided. */
function generatedBody(options?: Version7Options): string {
  return v7(options).replace(/-/g, '');
}
