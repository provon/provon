import { describe, expect, it } from 'vitest';
import {
  GATEWAY_CALLER_CONTEXT_ATTRIBUTES,
  callerContextAttributes,
  extractGatewayContextAttributes,
  resolveGatewayTraceBoundary,
} from './context.js';

describe('gateway caller context', () => {
  it('classifies every context header as caller context, however it is spelled', () => {
    const headers = new Headers({
      'x-otel-gen-ai-conversation-id': 'conv_1',
      'x-otel-gen-ai-agent-id': 'agent_1',
      'x-otel-gen-ai-agent-name': 'Support',
      'x-otel-gen-ai-agent-version': '2',
      'x-otel-gen-ai-workflow-name': 'triage',
      'x-otel-user-id': 'user_1',
      'x-otel-session-id': 'session_1',
    });

    const extracted = extractGatewayContextAttributes(headers);

    // Caller context arrives from headers only, so nothing a caller can send may
    // be treated as inference telemetry. A prefix test would drop the five
    // attributes OTel names `gen_ai.*`.
    expect(callerContextAttributes(extracted)).toEqual(extracted);
    for (const key of Object.keys(extracted)) {
      expect(GATEWAY_CALLER_CONTEXT_ATTRIBUTES.has(key)).toBe(true);
    }
    expect(Object.keys(extracted).filter((key) => key.startsWith('gen_ai.'))).toHaveLength(5);
  });

  it('keeps inference telemetry out of caller context', () => {
    // Shape of what the gateway measures itself; none of it may pass as context.
    const measured = {
      'gen_ai.usage.input_tokens': 10,
      'gen_ai.request.model': 'gpt-4o',
      'gen_ai.response.id': 'resp_1',
      'gen_ai.cost.total.usd': 0.01,
    };

    expect(callerContextAttributes(measured)).toEqual({});
  });

  it('resolves the trace boundary from headers, then falls back per request', () => {
    const explicit = resolveGatewayTraceBoundary(
      new Headers({ 'x-otel-trace-id': 'trace_1', 'x-otel-gen-ai-conversation-id': 'conv_1' }),
      'req_1',
    );
    expect(explicit.traceId).toBe('trace_1');

    const conversation = resolveGatewayTraceBoundary(
      new Headers({ 'x-otel-gen-ai-conversation-id': 'conv_1' }),
      'req_1',
    );
    expect(conversation.traceId).toBe('conv_1');

    // x-session-id is an alias for the conversation header and produces the same
    // multi-request trace boundary.
    const session = resolveGatewayTraceBoundary(new Headers({ 'x-session-id': 'sess_1' }), 'req_1');
    expect(session.traceId).toBe('sess_1');
    expect(session.rootSpanId).not.toBeNull();

    // x-session-affinity and x-client-request-id are equivalent aliases.
    const affinity = resolveGatewayTraceBoundary(
      new Headers({ 'x-session-affinity': 'aff_1' }),
      'req_1',
    );
    expect(affinity.traceId).toBe('aff_1');
    expect(affinity.rootSpanId).not.toBeNull();

    const clientRequest = resolveGatewayTraceBoundary(
      new Headers({ 'x-client-request-id': 'cli_1' }),
      'req_1',
    );
    expect(clientRequest.traceId).toBe('cli_1');
    expect(clientRequest.rootSpanId).not.toBeNull();

    // session_id (underscore) is also an equivalent alias.
    const underscoreSession = resolveGatewayTraceBoundary(
      new Headers({ session_id: 'session-6b01eeef-3224-44f1-9e69-76603890e24c' }),
      'req_1',
    );
    expect(underscoreSession.traceId).toBe('session-6b01eeef-3224-44f1-9e69-76603890e24c');
    expect(underscoreSession.rootSpanId).not.toBeNull();

    // Every request in the same session computes the same synthesized root.
    expect(
      resolveGatewayTraceBoundary(new Headers({ 'x-session-id': 'sess_1' }), 'req_2').rootSpanId,
    ).toBe(session.rootSpanId);

    // The primary conversation header takes precedence over all aliases when
    // several are present.
    const allAliases = resolveGatewayTraceBoundary(
      new Headers({
        'x-otel-gen-ai-conversation-id': 'conv_primary',
        'x-session-id': 'sess_alias',
        'x-session-affinity': 'aff_alias',
        'x-client-request-id': 'cli_alias',
      }),
      'req_1',
    );
    expect(allAliases.traceId).toBe('conv_primary');

    // Among aliases, x-session-id > x-session-affinity > x-client-request-id.
    const aliasPrecedence = resolveGatewayTraceBoundary(
      new Headers({
        'x-session-affinity': 'aff_alias',
        'x-client-request-id': 'cli_alias',
      }),
      'req_1',
    );
    expect(aliasPrecedence.traceId).toBe('aff_alias');

    // A trace spanning many requests needs a span to parent them; the id is
    // derived, so every request in the conversation computes the same one.
    expect(conversation.rootSpanId).not.toBeNull();
    expect(
      resolveGatewayTraceBoundary(
        new Headers({ 'x-otel-gen-ai-conversation-id': 'conv_1' }),
        'req_2',
      ).rootSpanId,
    ).toBe(conversation.rootSpanId);

    // A single-request trace is already rooted by its own SERVER span.
    const fallback = resolveGatewayTraceBoundary(new Headers(), 'req_1');
    expect(fallback).toEqual({ traceId: 'req_1', rootSpanId: null });
  });

  it('maps session aliases to the conversation attribute with primary precedence', () => {
    // Each alias alone lands on gen_ai.conversation.id.
    for (const [header, value] of [
      ['x-session-id', 'sess_1'],
      ['x-session-affinity', 'aff_1'],
      ['x-client-request-id', 'cli_1'],
      ['session_id', 'session-6b01eeef'],
    ] as const) {
      const extracted = extractGatewayContextAttributes(new Headers({ [header]: value }));
      expect(extracted['gen_ai.conversation.id']).toBe(value);
    }

    // All aliases plus the primary header: the primary value wins because it is listed
    // last in the header map and overwrites the others.
    const all = extractGatewayContextAttributes(
      new Headers({
        'x-otel-gen-ai-conversation-id': 'conv_primary',
        'x-session-id': 'sess_alias',
        'x-session-affinity': 'aff_alias',
        'x-client-request-id': 'cli_alias',
        session_id: 'underscore_alias',
      }),
    );
    expect(all['gen_ai.conversation.id']).toBe('conv_primary');
  });

  it('derives agent name and version from User-Agent when explicit agent headers are absent', () => {
    const extracted = extractGatewayContextAttributes(
      new Headers({
        'user-agent':
          'deepseek-harness/0.1.2-rc.1 (+https://github.com/deepseek-ai/deepseek-harness)',
      }),
    );
    expect(extracted['gen_ai.agent.name']).toBe('deepseek-harness');
    expect(extracted['gen_ai.agent.version']).toBe('0.1.2-rc.1');
  });

  it('does not overwrite explicit agent headers with User-Agent', () => {
    const extracted = extractGatewayContextAttributes(
      new Headers({
        'x-otel-gen-ai-agent-name': 'ExplicitAgent',
        'x-otel-gen-ai-agent-version': '9.9.9',
        'user-agent':
          'deepseek-harness/0.1.2-rc.1 (+https://github.com/deepseek-ai/deepseek-harness)',
      }),
    );
    expect(extracted['gen_ai.agent.name']).toBe('ExplicitAgent');
    expect(extracted['gen_ai.agent.version']).toBe('9.9.9');
  });

  it('parses simple name/version User-Agent strings and ignores non-matching ones', () => {
    const parsed = extractGatewayContextAttributes(new Headers({ 'user-agent': 'curl/8.0' }));
    expect(parsed['gen_ai.agent.name']).toBe('curl');
    expect(parsed['gen_ai.agent.version']).toBe('8.0');

    const ignored = extractGatewayContextAttributes(
      new Headers({ 'user-agent': 'just-a-plain-agent-string' }),
    );
    expect(ignored['gen_ai.agent.name']).toBeUndefined();
    expect(ignored['gen_ai.agent.version']).toBeUndefined();
  });
});
