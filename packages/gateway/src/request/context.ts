import type { AttributeValue } from '@provon/telemetry-schema';
import { hashGatewayTraceRootSpanId } from './request-ids.js';

export type GatewayContextAttributes = Record<string, AttributeValue>;

const MAX_CONTEXT_ATTRIBUTE_VALUE_LENGTH = 512;

/**
 * Caller-supplied context headers and the OTel attribute each becomes.
 *
 * Every entry describes *who is calling* — the identity, session, conversation,
 * agent and workflow the request belongs to. None of them describe the inference
 * call itself; that is measured by the gateway and lives in `gateway.*` on the
 * SERVER span and `gen_ai.*` on the outbound CLIENT span.
 *
 * Some of these attributes are named `gen_ai.*` because that is what the OTel
 * GenAI semantic conventions call them. That naming makes an attribute's *name*
 * useless as a test for what it means: `gen_ai.conversation.id` is caller
 * identity, while `gen_ai.usage.input_tokens` is call telemetry. Consumers that
 * need one and not the other must select by role, which is why this map is the
 * single place the roles are declared.
 */
const OTEL_HEADER_ATTRIBUTE_MAP = {
  // Aliases for x-otel-gen-ai-conversation-id; placed before the primary
  // header so the latter wins when several are present.
  'x-session-id': 'gen_ai.conversation.id',
  'x-session-affinity': 'gen_ai.conversation.id',
  'x-client-request-id': 'gen_ai.conversation.id',
  session_id: 'gen_ai.conversation.id',
  'x-otel-gen-ai-conversation-id': 'gen_ai.conversation.id',
  'x-otel-user-id': 'user.id',
  'x-otel-user-hash': 'user.hash',
  'x-otel-user-name': 'user.name',
  'x-otel-user-full-name': 'user.full_name',
  'x-otel-user-email': 'user.email',
  'x-otel-session-id': 'session.id',
  'x-otel-gen-ai-agent-id': 'gen_ai.agent.id',
  'x-otel-gen-ai-agent-name': 'gen_ai.agent.name',
  'x-otel-gen-ai-agent-version': 'gen_ai.agent.version',
  'x-otel-gen-ai-workflow-name': 'gen_ai.workflow.name',
} as const;

/**
 * Attributes carrying caller context, as opposed to inference-call telemetry.
 *
 * Derived from the header map so a new context header cannot be added without
 * joining this set, and so no caller-context attribute can be misclassified by
 * how it happens to be spelled.
 */
export const GATEWAY_CALLER_CONTEXT_ATTRIBUTES: ReadonlySet<string> = new Set(
  Object.values(OTEL_HEADER_ATTRIBUTE_MAP),
);

export function extractGatewayContextAttributes(headers: Headers): GatewayContextAttributes {
  const attributes: GatewayContextAttributes = {};

  for (const [headerName, attributeName] of Object.entries(OTEL_HEADER_ATTRIBUTE_MAP)) {
    const value = normalizedHeaderValue(headers.get(headerName));
    if (value) attributes[attributeName] = value;
  }

  // User-Agent is a fallback for agent identity: when no explicit
  // x-otel-gen-ai-agent-name header is present, parse the leading "name/version"
  // token (e.g. "deepseek-harness/0.1.2-rc.1 (+https://...)") and populate both
  // agent.name and agent.version. Explicit agent headers always win because
  // they are processed first in the map above.
  if (!attributes['gen_ai.agent.name']) {
    const userAgent = normalizedHeaderValue(headers.get(USER_AGENT_HEADER));
    if (userAgent) {
      const agent = extractAgentIdentityFromUserAgent(userAgent);
      if (agent) {
        attributes['gen_ai.agent.name'] = agent.name;
        attributes['gen_ai.agent.version'] = agent.version;
      }
    }
  }

  return attributes;
}

function extractAgentIdentityFromUserAgent(
  userAgent: string,
): { name: string; version: string } | null {
  const match = userAgent.match(USER_AGENT_NAME_VERSION_RE);
  if (!match || !match[1] || !match[2]) return null;
  return { name: match[1], version: match[2] };
}

/**
 * Caller context for a span that is not the outbound inference call.
 *
 * Caller context describes the request regardless of which span represents it,
 * so it is carried in full. Only GenAI attributes the *gateway itself* measures
 * — model, usage, cost, response — are reserved for the CLIENT span, and none of
 * those arrive through context headers, so there is nothing here to withhold.
 */
export function callerContextAttributes(
  attributes: GatewayContextAttributes | undefined,
): GatewayContextAttributes {
  if (!attributes) return {};
  return Object.fromEntries(
    Object.entries(attributes).filter(([key]) => GATEWAY_CALLER_CONTEXT_ATTRIBUTES.has(key)),
  );
}

export const GATEWAY_TRACE_ID_HEADER = 'x-otel-trace-id';
export const GATEWAY_CONVERSATION_ID_HEADER = 'x-otel-gen-ai-conversation-id';
/** Aliases for GATEWAY_CONVERSATION_ID_HEADER; accepted as equivalent session boundaries. */
export const GATEWAY_SESSION_ID_HEADER = 'x-session-id';
export const GATEWAY_SESSION_AFFINITY_HEADER = 'x-session-affinity';
export const GATEWAY_CLIENT_REQUEST_ID_HEADER = 'x-client-request-id';
export const GATEWAY_UNDERSCORE_SESSION_ID_HEADER = 'session_id';

/** Header parsed as a fallback source of agent identity when explicit agent headers are absent. */
const USER_AGENT_HEADER = 'user-agent';

/**
 * Matches the leading "name/version" token of a User-Agent string, e.g.
 * "deepseek-harness/0.1.2-rc.1 (+https://github.com/...)" →
 * name="deepseek-harness", version="0.1.2-rc.1".
 */
const USER_AGENT_NAME_VERSION_RE = /^([^/\s]+)\/([^\s(]+)/;

/**
 * The trace a gateway request belongs to, and how that trace is rooted.
 *
 * A trace is a span tree, so a trace spanning several requests needs a span that
 * parents them. `rootSpanId` is that span when the boundary outlives a single
 * request; each request's SERVER span becomes its child, and the gateway emits
 * the root itself. It is `null` when the trace is exactly one request, because
 * then the SERVER span already is the root and synthesizing a parent for it
 * would add a tree level carrying no information.
 *
 * The id is derived from the trace id rather than remembered, so every request
 * in a conversation computes the same value without the gateway holding state.
 * Storage keys span rows by `(trace_id, span_id)`, so the repeated emissions
 * collapse onto one row instead of accumulating duplicate roots.
 */
export interface GatewayTraceBoundary {
  readonly traceId: string;
  readonly rootSpanId: string | null;
}

/**
 * Resolves the trace boundary for a gateway request.
 *
 * Fallback order:
 *   1. x-otel-trace-id              — explicit trace boundary (per-turn, per-conversation, etc.)
 *   2. x-otel-gen-ai-conversation-id — conversation-scoped trace boundary
 *   3. x-session-id                 — alias for (2)
 *   4. x-session-affinity           — alias for (2)
 *   5. x-client-request-id          — alias for (2)
 *   6. session_id                   — alias for (2)
 *   7. requestId                     — per-request trace (backward-compatible default)
 *
 * The first six can group many requests, so they are rooted by a synthesized
 * span. The seventh cannot, so it stays single-rooted.
 *
 * The gateway is stateless: it does not know what a "turn" or "conversation" is.
 * The client owns the trace boundary and communicates it through these headers.
 */
export function resolveGatewayTraceBoundary(
  headers: Headers,
  requestId: string,
): GatewayTraceBoundary {
  const explicitTraceId = normalizedHeaderValue(headers.get(GATEWAY_TRACE_ID_HEADER));
  if (explicitTraceId) return multiRequestTraceBoundary(explicitTraceId);
  const conversationId = resolveConversationId(headers);
  if (conversationId) return multiRequestTraceBoundary(conversationId);
  return { traceId: requestId, rootSpanId: null };
}

/**
 * Resolves the conversation/session id from accepted header aliases.
 *
 * `x-otel-gen-ai-conversation-id` takes precedence, followed by the aliases
 * in declaration order, so the Provon-native header wins when several are
 * present.
 */
function resolveConversationId(headers: Headers): string | null {
  return (
    normalizedHeaderValue(headers.get(GATEWAY_CONVERSATION_ID_HEADER)) ??
    normalizedHeaderValue(headers.get(GATEWAY_SESSION_ID_HEADER)) ??
    normalizedHeaderValue(headers.get(GATEWAY_SESSION_AFFINITY_HEADER)) ??
    normalizedHeaderValue(headers.get(GATEWAY_CLIENT_REQUEST_ID_HEADER)) ??
    normalizedHeaderValue(headers.get(GATEWAY_UNDERSCORE_SESSION_ID_HEADER))
  );
}

export function resolveGatewayTraceId(headers: Headers, requestId: string): string {
  return resolveGatewayTraceBoundary(headers, requestId).traceId;
}

function multiRequestTraceBoundary(traceId: string): GatewayTraceBoundary {
  return {
    traceId,
    rootSpanId: hashGatewayTraceRootSpanId(traceId),
  };
}

export function contextStringAttribute(
  attributes: GatewayContextAttributes | undefined,
  key: string,
): string | null {
  const value = attributes?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizedHeaderValue(value: string | null): string | null {
  const normalized = value?.trim();
  if (!normalized) return null;
  return normalized.slice(0, MAX_CONTEXT_ATTRIBUTE_VALUE_LENGTH);
}
