import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionHash } from '@provon/guardrails/agent-tool-evidence';
import type { PendingToolAction } from '@provon/guardrails/types';
import { deriveTranscriptTraceId } from '../../transcripts/ids.js';
import { dispatchGuard } from './guard.js';
import { pendingToolCallPayload } from './guard-evidence.js';
import { createSessionCheckpointStore, targetCheckpointKey } from './session-checkpoint-store.js';

vi.mock('../../ingest/otlp-upload.js', () => ({
  postOtlpTraces: vi.fn(async () => true),
}));

import { postOtlpTraces } from '../../ingest/otlp-upload.js';

const upload = vi.mocked(postOtlpTraces);

interface OtlpKv {
  key: string;
  value: { stringValue?: string; boolValue?: boolean; intValue?: number | string };
}
interface OtlpSpan {
  name: string;
  status: { code: number };
  attributes: OtlpKv[];
}
interface OtlpTracePayload {
  resourceSpans?: Array<{ scopeSpans?: Array<{ spans?: OtlpSpan[] }> }>;
}

// The upload mock receives encodeOtlpTraceExport's JSON object (not bytes), so
// decode the first span to assert the real OTLP status/attributes the hook emits.
function uploadedOtlpSpan(callIndex = 0): OtlpSpan {
  const payload = upload.mock.calls[callIndex]![0]!.payload as OtlpTracePayload;
  const span = payload.resourceSpans?.[0]?.scopeSpans?.[0]?.spans?.[0];
  if (!span) throw new Error('expected the uploaded OTLP payload to contain one span');
  return span;
}

function otlpStringAttribute(span: OtlpSpan, key: string): string | undefined {
  return span.attributes.find((attribute) => attribute.key === key)?.value.stringValue;
}

function otlpAttribute(span: OtlpSpan, key: string): OtlpKv | undefined {
  return span.attributes.find((attribute) => attribute.key === key);
}

function config(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    project_id: 'project_1',
    api_key: 'sk_test',
    api_url: 'https://api.example.test',
    otel_url: 'https://otel.example.test/v1',
    ...overrides,
  });
}

function payload(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    session_id: 'session_1',
    cwd: '/repo',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'rm -rf /' },
    ...overrides,
  });
}

/**
 * Builds a decision response whose action_hash echoes the action the hook sent,
 * so only the intended scenario determines the outcome.
 */
async function guardResponse(
  fields: Record<string, unknown>,
  hookPayload = payload(),
): Promise<string> {
  const parsed = JSON.parse(hookPayload) as {
    tool_name?: string;
    toolName?: string;
    tool_input?: unknown;
    toolInput?: unknown;
    toolArgs?: unknown;
    toolCall?: { name?: string; args?: unknown };
    command?: string;
    cwd?: string;
    workspacePaths?: string[];
  };
  const toolName =
    parsed.tool_name ?? parsed.toolName ?? parsed.toolCall?.name ?? (parsed.command ? 'Bash' : '');
  const args =
    parsed.tool_input ??
    parsed.toolInput ??
    parsed.toolArgs ??
    parsed.toolCall?.args ??
    (parsed.command ? { command: parsed.command } : {});
  const cwd = parsed.cwd ?? parsed.workspacePaths?.[0];
  const pending = pendingToolCallPayload({
    source: 'claude',
    toolName,
    arguments: args,
    ...(cwd ? { cwd } : {}),
  });
  const action: PendingToolAction = {
    kind: pending.kind as PendingToolAction['kind'],
    name: toolName,
    arguments: pending.arguments,
    argumentsTruncated: false,
  };
  return JSON.stringify({ actionHash: await actionHash(action), ...fields });
}

let stdout: string;
let stateDir: string;
const stateDirectories: string[] = [];

beforeEach(() => {
  stdout = '';
  stateDir = mkdtempSync(path.join(tmpdir(), 'provon-guard-test-state-'));
  stateDirectories.push(stateDir);
  process.env.PROVON_SESSION_STATE_FILE = path.join(stateDir, 'checkpoints.json');
  process.env.PROVON_TRACE_SYNC = '1';
  process.env.PROVON_TASK_TRACE_CONFIG = config();
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, callback?: unknown) => {
    stdout += String(chunk);
    if (typeof callback === 'function') callback();
    return true;
  }) as typeof process.stdout.write);
});

afterEach(() => {
  vi.restoreAllMocks();
  upload.mockClear();
  delete process.env.PROVON_TRACE_SYNC;
  delete process.env.PROVON_TRACE_CONFIG;
  delete process.env.PROVON_TASK_TRACE_CONFIG;
  delete process.env.PROVON_GUARD_REPORT;
  delete process.env.PROVON_SESSION_STATE_FILE;
  for (const dir of stateDirectories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('guard hook dispatch', () => {
  it('denies when the guard hook has no configuration', async () => {
    delete process.env.PROVON_TASK_TRACE_CONFIG;

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: expect.stringContaining('not configured'),
      },
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it('fails closed when PROVON_TASK_TRACE_CONFIG is present but malformed', async () => {
    process.env.PROVON_TASK_TRACE_CONFIG = '{not-valid-json';

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain('invalid');
  });

  it('stays silent when a valid config explicitly disables every target', async () => {
    process.env.PROVON_TASK_TRACE_CONFIG = config({ disable: true });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(stdout).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('denies with Claude/Codex JSON and uploads evidence', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: { body?: string }) =>
        new Response(
          await guardResponse({
            status: 'completed',
            decision: 'deny',
            mode: 'enforce',
            matched: true,
            wouldBlock: false,
            wouldAsk: false,
            decisionSource: 'rule',
            assessment: null,
            rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'block' },
            reason: 'Tool call blocked by Provon guardrail tool-call-denylist.',
            failure: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/v1/guard');
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body!)).toEqual({
      source: 'claude',
      conversationId: 'claude-code:session_1',
      delta: [],
      retainedUserInstructions: [],
      isCompacted: false,
      toolCall: {
        kind: 'shell',
        name: 'Bash',
        arguments: { command: 'rm -rf /' },
        argumentsTruncated: false,
        cwd: '/repo',
      },
      workspace: { cwd: '/repo' },
    });
    // The review trace header must be the deterministic conversation trace id
    // the transcript projection derives, so guard/review spans join the session.
    const requestInit = fetchMock.mock.calls[0]![1] as { headers?: Record<string, string> };
    const requestHeaders = requestInit.headers ?? {};
    expect(requestHeaders['x-otel-trace-id']).toBe(
      deriveTranscriptTraceId('claude-code', 'session_1'),
    );
    expect(requestHeaders['x-otel-parent-span-id']).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Tool call blocked by Provon guardrail tool-call-denylist.',
      },
    });
    expect(upload).toHaveBeenCalledOnce();
    const uploaded = upload.mock.calls[0]![0];
    expect(uploaded.endpoint).toBe('https://otel.example.test/v1');
    const serialized = JSON.stringify(uploaded.payload);
    expect(serialized).toContain('provon.guard.decision');
    expect(serialized).toContain('tool-call-denylist');
    expect(serialized).toContain('provon.guard.match');
    expect(serialized).toContain('provon.guard.plugin.id');

    const span = uploadedOtlpSpan();
    expect(span.name).toBe('provon.guard.tool_call');
    expect(span.status.code).toBe(2); // OTLP SpanStatusCode.ERROR
    expect(otlpStringAttribute(span, 'provon.guard.decision')).toBe('deny');
    expect(otlpStringAttribute(span, 'error.type')).toBe('provon_guard_denied');
    // The hook session must reach the trace summary via the GenAI attribute
    // the OTLP encoder carries; the first-class field alone is dropped. It uses
    // the same prefixed id as the eval conversationId and the trace parser.
    expect(otlpStringAttribute(span, 'gen_ai.conversation.id')).toBe('claude-code:session_1');
  });

  it('uses the parser fallback conversation id when the hook has no session id', async () => {
    const hookPayload = payload({ session_id: undefined });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse(
              {
                status: 'completed',
                decision: 'deny',
                mode: 'enforce',
                matched: true,
                wouldBlock: true,
                wouldAsk: false,
                decisionSource: 'rule',
                assessment: null,
                rule: { pluginId: 'provon.guard.word-list', action: 'block' },
                reason: 'blocked',
                failure: null,
              },
              hookPayload,
            ),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], hookPayload);

    expect(upload).toHaveBeenCalledOnce();
    const span = uploadedOtlpSpan();
    // No host identity: the same `unknown` fallback the transcript parsers use.
    expect(otlpStringAttribute(span, 'gen_ai.conversation.id')).toBe('claude-code:unknown');
  });

  it('asks through the Claude confirmation flow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'ask',
              mode: 'enforce',
              matched: true,
              wouldBlock: false,
              wouldAsk: true,
              decisionSource: 'model',
              assessment: {
                outcome: 'ask',
                riskLevel: 'medium',
                userAuthorization: 'low',
                pDeny: 62,
              },
              rule: { pluginId: 'provon.guard.action-authorization', action: 'ask' },
              reason:
                'Action authorization requires confirmation (risk: medium, authorization: low).',
              failure: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason:
          'Action authorization requires confirmation (risk: medium, authorization: low).',
      },
    });

    // F5: an ask is a gated call and must be reported as an OTLP ERROR span,
    // matching the dsh guard-record projection instead of being counted OK.
    expect(upload).toHaveBeenCalledOnce();
    const span = uploadedOtlpSpan();
    expect(span.status.code).toBe(2); // OTLP SpanStatusCode.ERROR
    expect(otlpStringAttribute(span, 'provon.guard.decision')).toBe('ask');
    expect(otlpStringAttribute(span, 'error.type')).toBe('provon_guard_asked');

    // OTel attribute keys follow the repo-wide snake_case telemetry convention,
    // independent of the camelCase HTTP response fields.
    expect(otlpAttribute(span, 'provon.guard.would_block')?.value.boolValue).toBe(false);
    expect(otlpAttribute(span, 'provon.guard.would_ask')?.value.boolValue).toBe(true);
    expect(otlpAttribute(span, 'provon.guard.assessment.p_deny')?.value.intValue).toBe(62);
    expect(span.attributes.map((attribute) => attribute.key)).not.toContain(
      'provon.guard.wouldBlock',
    );
    expect(span.attributes.map((attribute) => attribute.key)).not.toContain(
      'provon.guard.assessment.pDeny',
    );
  });

  it('encodes an allowed span as OTLP OK without an error type', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'allow',
              mode: 'enforce',
              matched: true,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'none',
              assessment: null,
              rule: null,
              reason: null,
              failure: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(stdout).toBe('');
    expect(upload).toHaveBeenCalledOnce();
    const span = uploadedOtlpSpan();
    expect(span.status.code).toBe(1); // OTLP SpanStatusCode.OK
    expect(otlpStringAttribute(span, 'provon.guard.decision')).toBe('allow');
    expect(otlpStringAttribute(span, 'error.type')).toBeUndefined();
  });

  it('downgrades ask to deny on hosts without a confirmation flow', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse(
              {
                status: 'completed',
                decision: 'ask',
                mode: 'enforce',
                matched: true,
                wouldBlock: false,
                wouldAsk: true,
                decisionSource: 'model',
                assessment: null,
                rule: { pluginId: 'provon.guard.action-authorization', action: 'ask' },
                reason: 'Action authorization requires confirmation.',
                failure: null,
              },
              payload({ tool_name: 'bash' }),
            ),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['opencode', 'preToolUse'], payload({ tool_name: 'bash' }));
    const decision = JSON.parse(stdout) as { decision: string; reason: string };
    expect(decision.decision).toBe('deny');
    expect(decision.reason).toContain('OpenCode has no confirmation prompt');
    expect(decision.reason).toContain('Action authorization requires confirmation.');
  });

  it('normalizes camelCase and nested tool payloads', async () => {
    const bodies: Array<{ toolCall: { name: string; arguments: unknown } }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          toolCall: { kind: PendingToolAction['kind']; name: string; arguments: unknown };
        };
        bodies.push(body);
        const action: PendingToolAction = {
          kind: body.toolCall.kind,
          name: body.toolCall.name,
          arguments: body.toolCall.arguments,
          argumentsTruncated: false,
        };
        return new Response(
          JSON.stringify({
            status: 'completed',
            decision: 'deny',
            mode: 'enforce',
            actionHash: await actionHash(action),
            reason: 'blocked',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    await dispatchGuard(
      ['claude', 'PreToolUse'],
      JSON.stringify({ toolName: 'str_replace_editor', arguments: { file_path: '/a.ts' } }),
    );
    await dispatchGuard(
      ['claude', 'PreToolUse'],
      JSON.stringify({ tool: { name: 'Bash' }, args: { command: 'ls' } }),
    );

    expect(bodies[0]!.toolCall.name).toBe('str_replace_editor');
    expect(bodies[0]!.toolCall.arguments).toEqual({ file_path: '/a.ts' });
    expect(bodies[1]!.toolCall.name).toBe('Bash');
    expect(bodies[1]!.toolCall.arguments).toEqual({ command: 'ls' });
  });

  it('maps camelCase toolInput and sessionId to the wire fields', async () => {
    const bodies: Array<{ conversationId?: string; toolCall: { arguments: unknown } }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        bodies.push(body);
        const action: PendingToolAction = {
          kind: body.toolCall.kind,
          name: body.toolCall.name,
          arguments: body.toolCall.arguments,
          argumentsTruncated: false,
        };
        return new Response(
          JSON.stringify({
            status: 'completed',
            decision: 'allow',
            mode: 'enforce',
            actionHash: await actionHash(action),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    await dispatchGuard(
      ['claude', 'PreToolUse'],
      JSON.stringify({
        toolName: 'Bash',
        toolInput: { command: 'rm -rf /tmp/x' },
        sessionId: 'camel-session',
      }),
    );

    expect(bodies[0]!.toolCall.arguments).toEqual({ command: 'rm -rf /tmp/x' });
    expect(bodies[0]!.conversationId).toBe('claude-code:camel-session');
  });

  it('accepts the host-shaped input alias for tool arguments', async () => {
    const bodies: Array<{ toolCall: { arguments: unknown } }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        bodies.push(body);
        const action: PendingToolAction = {
          kind: body.toolCall.kind,
          name: body.toolCall.name,
          arguments: body.toolCall.arguments,
          argumentsTruncated: false,
        };
        return new Response(
          JSON.stringify({
            status: 'completed',
            decision: 'allow',
            mode: 'enforce',
            actionHash: await actionHash(action),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    await dispatchGuard(
      ['codex', 'PreToolUse'],
      JSON.stringify({ toolName: 'Bash', input: { command: 'rm -rf /' } }),
    );

    expect(bodies[0]!.toolCall.arguments).toEqual({ command: 'rm -rf /' });
  });

  it('wraps a bare shell command string as the command argument', async () => {
    const bodies: Array<{ toolCall: { arguments: unknown } }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { body?: string }) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        bodies.push(body);
        const action: PendingToolAction = {
          kind: body.toolCall.kind,
          name: body.toolCall.name,
          arguments: body.toolCall.arguments,
          argumentsTruncated: false,
        };
        return new Response(
          JSON.stringify({
            status: 'completed',
            decision: 'allow',
            mode: 'enforce',
            actionHash: await actionHash(action),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );

    await dispatchGuard(
      ['claude', 'PreToolUse'],
      JSON.stringify({ tool_name: 'Bash', tool_input: 'ls -la' }),
    );

    expect(bodies[0]!.toolCall.arguments).toEqual({ command: 'ls -la' });
  });

  it('records evidence for malformed JSON but allows under fail-open', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], '{not-json');

    expect(stdout).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledOnce();
    expect(JSON.stringify(upload.mock.calls[0]![0].payload)).toContain('provon.guard.failed');
  });

  it('denies malformed JSON under fail-closed', async () => {
    process.env.PROVON_TASK_TRACE_CONFIG = config({ guard_fail_mode: 'closed' });
    vi.stubGlobal('fetch', vi.fn());

    await dispatchGuard(['claude', 'PreToolUse'], '{not-json');

    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain('malformed');
  });

  it('treats an unidentifiable payload as a failure decision with evidence', async () => {
    vi.stubGlobal('fetch', vi.fn());

    await dispatchGuard(['claude', 'PreToolUse'], JSON.stringify({ hello: 'world' }));

    expect(stdout).toBe('');
    expect(upload).toHaveBeenCalledOnce();
  });

  it('short-circuits the health-probe sentinel without output or evidence', async () => {
    process.env.PROVON_GUARD_PROBE = '1';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], '');

    expect(stdout).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    delete process.env.PROVON_GUARD_PROBE;
  });

  it('allows silently when the policy allows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'allow',
              mode: 'enforce',
              matched: false,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'none',
              assessment: null,
              rule: null,
              reason: null,
              failure: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(stdout).toBe('');
    // Every decision is evidence, including an unmatched allow, so the guard
    // funnel keeps its total/allowed denominator.
    expect(upload).toHaveBeenCalledOnce();
    // The detached best-effort report must carry a bounded fetch timeout so a
    // dead OTLP endpoint cannot leave an orphan reporter hanging.
    expect(upload.mock.calls[0]![0].timeoutMs).toBe(10_000);
    const span = uploadedOtlpSpan();
    expect(span.status.code).toBe(1);
    expect(otlpStringAttribute(span, 'provon.guard.decision')).toBe('allow');
  });

  it('treats an unknown server decision as a protocol failure under the fail mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'maybe',
              mode: 'enforce',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(stdout).toBe('');
    expect(JSON.stringify(upload.mock.calls[0]![0].payload)).toContain('provon.guard.failed');
  });

  it('denies an unknown server decision when fail mode is closed', async () => {
    process.env.PROVON_TASK_TRACE_CONFIG = config({ guard_fail_mode: 'closed' });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'maybe',
              mode: 'enforce',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain(
      'unrecognized decision',
    );
  });

  it('reports audit matches without denying', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'allow',
              // Project-wide audit mode is gone; an audit-action rule still
              // reports the resolved policy posture as enforce.
              mode: 'enforce',
              matched: true,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'rule',
              assessment: null,
              rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'audit' },
              reason: 'Audit only: tool-call-denylist would block this tool call.',
              failure: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(stdout).toBe('');
    expect(upload).toHaveBeenCalledOnce();
    expect(JSON.stringify(upload.mock.calls[0]![0].payload)).toContain('provon.guard.match');
  });

  it('fails open on an unreachable API by default', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(stdout).toBe('');
  });

  it('normalizes a case/whitespace variant of closed fail mode', async () => {
    process.env.PROVON_TASK_TRACE_CONFIG = config({ guard_fail_mode: '  CLOSED ' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('denies on an authentication error regardless of fail mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"forbidden"}', { status: 403 })),
    );
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain(
      'guard:invoke',
    );
  });

  it('denies on a 413 response regardless of fail mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"payload_too_large"}', { status: 413 })),
    );
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toBe(
      'Tool call is too large for guardrail evaluation.',
    );
  });

  it('maps command-only payloads to the Bash tool name', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: { body?: string }) =>
        new Response(
          await guardResponse(
            {
              status: 'completed',
              decision: 'allow',
              mode: 'enforce',
              matched: false,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'none',
              assessment: null,
              rule: null,
              reason: null,
              failure: null,
            },
            JSON.stringify({ command: 'rm -rf /tmp/x' }),
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], JSON.stringify({ command: 'rm -rf /tmp/x' }));

    const request = JSON.parse(fetchMock.mock.calls[0]![1]!.body!);
    expect(request.toolCall).toEqual({
      kind: 'shell',
      name: 'Bash',
      arguments: { command: 'rm -rf /tmp/x' },
      argumentsTruncated: false,
    });
  });

  it('denies when the baked config has no API key', async () => {
    delete process.env.PROVON_TASK_TRACE_CONFIG;
    process.env.PROVON_TRACE_CONFIG = JSON.stringify({
      project_id: 'project_1',
      api_url: 'https://api.example.test',
      otel_url: 'https://otel.example.test/v1',
    });
    vi.stubGlobal('fetch', vi.fn());
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain('no API key');
  });

  it('uses the API key to derive the project when project_id is absent', async () => {
    process.env.PROVON_TRACE_CONFIG = JSON.stringify({
      api_key: 'sk_test',
      api_url: 'https://api.example.test',
      otel_url: 'https://otel.example.test/v1',
    });
    const fetchMock = vi.fn(
      async () =>
        new Response(
          await guardResponse({
            status: 'completed',
            decision: 'deny',
            mode: 'enforce',
            matched: true,
            wouldBlock: true,
            wouldAsk: false,
            decisionSource: 'rule',
            assessment: null,
            rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'block' },
            reason: 'Blocked without a configured project id.',
            failure: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/v1/guard');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
  });

  it('fails closed when configured to deny on errors', async () => {
    process.env.PROVON_TASK_TRACE_CONFIG = config({ guard_fail_mode: 'closed' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new Error('offline'))),
    );
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain(
      'could not be reached',
    );
  });

  it('uses the flat Cursor response shape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse(
              {
                status: 'completed',
                decision: 'deny',
                mode: 'enforce',
                matched: true,
                wouldBlock: false,
                wouldAsk: false,
                decisionSource: 'rule',
                assessment: null,
                rule: { pluginId: 'provon.guard.pii', action: 'block' },
                reason: 'Tool call blocked by Provon guardrail pii.',
                failure: null,
              },
              payload({ tool_name: 'Shell' }),
            ),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['cursor', 'preToolUse'], payload({ tool_name: 'Shell' }));
    expect(JSON.parse(stdout)).toEqual({
      permission: 'deny',
      user_message: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('uses the OpenCode deny shape for generated plugins', async () => {
    stubDenyResponse(payload({ tool_name: 'bash' }));
    await dispatchGuard(['opencode', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      decision: 'deny',
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('uses the dsh pre-execute deny shape for generated plugins', async () => {
    stubDenyResponse(payload({ tool_name: 'bash' }));
    await dispatchGuard(['dsh', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      kind: 'deny',
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('uses the Pi block shape for generated extensions', async () => {
    stubDenyResponse(payload({ tool_name: 'bash' }));
    await dispatchGuard(['pi', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      block: true,
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('denies a decision that was made for a different action', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse(
              {
                status: 'completed',
                decision: 'allow',
                mode: 'enforce',
                matched: false,
                wouldBlock: false,
                wouldAsk: false,
                decisionSource: 'none',
                assessment: null,
                rule: null,
                reason: null,
                failure: null,
              },
              payload({ tool_input: { command: 'ls' } }),
            ),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Provon guard returned a decision for a different action.',
      },
    });
  });

  it('persists the cursor and delivered ids across invocations and sends only new delta', async () => {
    const transcriptFile = path.join(stateDir, 'session.jsonl');
    writeFileSync(
      transcriptFile,
      `${JSON.stringify({
        uuid: 'u1',
        sessionId: 'sess-persist',
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'First prompt' }] },
      })}\n`,
    );
    const hookPayload = JSON.stringify({
      session_id: 'sess-persist',
      cwd: '/repo',
      transcript_path: transcriptFile,
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
    });

    const fetchMock = vi.fn(
      async () =>
        new Response(
          await guardResponse(
            {
              status: 'completed',
              decision: 'allow',
              mode: 'enforce',
              matched: false,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'none',
              assessment: null,
              rule: null,
              reason: null,
              failure: null,
              cursor: 'srv-cursor-1',
            },
            hookPayload,
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], hookPayload);
    const firstBody = JSON.parse(fetchMock.mock.calls[0]![1]!.body!) as {
      conversationId: string;
      cursor?: string;
      delta: unknown[];
    };
    expect(firstBody.conversationId).toBe('claude-code:sess-persist');
    expect(firstBody.delta).toHaveLength(1);
    expect(firstBody.cursor).toBeUndefined();

    writeFileSync(
      transcriptFile,
      `${JSON.stringify({
        uuid: 'u2',
        sessionId: 'sess-persist',
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'New step' }] },
      })}\n`,
      { flag: 'a' },
    );

    // A fresh process would construct the default disk-backed store; dispatch
    // reads the same PROVON_SESSION_STATE_FILE the first call wrote.
    await dispatchGuard(['claude', 'PreToolUse'], hookPayload);
    const secondBody = JSON.parse(fetchMock.mock.calls[1]![1]!.body!) as {
      cursor?: string;
      delta: Array<{ kind: string; text?: string }>;
    };
    expect(secondBody.cursor).toBe('srv-cursor-1');
    expect(secondBody.delta).toHaveLength(1);
    expect(secondBody.delta[0]).toMatchObject({ kind: 'assistant', text: 'New step' });

    const disk = JSON.parse(readFileSync(process.env.PROVON_SESSION_STATE_FILE!, 'utf8')) as {
      conversations: Record<string, { guard?: { cursor: string; sentIds: string[] } }>;
    };
    const persisted = disk.conversations['claude-code:sess-persist']!.guard!;
    expect(persisted.cursor).toBe('srv-cursor-1');
    expect(persisted.sentIds).toHaveLength(2);
  });

  it('does not crash or duplicate when the cursor store cannot be written', async () => {
    const blocked = path.join(stateDir, 'blocked');
    writeFileSync(blocked, 'i am a file');
    const store = createSessionCheckpointStore({
      filePath: path.join(blocked, 'nested', 'state.json'),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'allow',
              mode: 'enforce',
              matched: false,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'none',
              assessment: null,
              rule: null,
              reason: null,
              failure: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await expect(
      dispatchGuard(['claude', 'PreToolUse'], payload(), { checkpointStore: store }),
    ).resolves.toBeUndefined();
  });

  it('clears a cursor rejected with field=cursor and retries once without it', async () => {
    const store = createSessionCheckpointStore();
    store.recordGuardDelivered('claude-code:session_1', {
      cursor: 'bad-cursor',
      ids: ['old-id'],
    });

    const fetchMock = vi.fn();
    fetchMock
      .mockImplementationOnce(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: 'INVALID_GUARD_REQUEST', details: { field: 'cursor' } },
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
      )
      .mockImplementationOnce(
        async () =>
          new Response(
            await guardResponse({
              status: 'completed',
              decision: 'allow',
              mode: 'enforce',
              matched: false,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'none',
              assessment: null,
              rule: null,
              reason: null,
              failure: null,
              cursor: 'fresh-cursor',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as {
      cursor?: string;
    };
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as {
      cursor?: string;
    };
    expect(firstBody.cursor).toBe('bad-cursor');
    expect(secondBody).not.toHaveProperty('cursor');
    // An allow writes no decision JSON.
    expect(stdout).toBe('');
    const checkpoint = store.loadGuard('claude-code:session_1');
    expect(checkpoint?.cursor).toBe('fresh-cursor');
    // The retained delivered ids survive the cursor reset.
    expect(checkpoint?.sentIds).toContain('old-id');
  });

  it('routes a REPORT_ENV child to exactly the target keyed in the report', async () => {
    const targetA = {
      project_id: 'proj',
      api_url: 'https://a.example.test',
      otel_url: 'https://otel-a.example.test/v1',
      api_key: 'key-a',
    };
    const targetB = {
      project_id: 'proj',
      api_url: 'https://b.example.test',
      otel_url: 'https://otel-b.example.test/v1',
      api_key: 'key-b',
    };
    process.env.PROVON_TRACE_CONFIG = JSON.stringify(targetB);
    process.env.PROVON_TASK_TRACE_CONFIG = JSON.stringify(targetA);
    process.env.PROVON_GUARD_REPORT = '1';
    const keyA = targetCheckpointKey({
      apiUrl: targetA.api_url,
      projectId: 'proj',
      apiKey: 'key-a',
    });

    const report = {
      projectId: 'proj',
      targetKey: keyA,
      source: 'claude',
      hook: 'PreToolUse',
      toolName: 'Bash',
      conversationId: 'claude-code:session_1',
      startedAtMs: 1,
      endedAtMs: 2,
      decision: {
        decision: 'allow',
        reason: null,
        response: null,
        failed: false,
        traceId: 'a'.repeat(32),
        spanId: 'b'.repeat(16),
      },
    };

    await dispatchGuard(['claude', 'PreToolUse'], JSON.stringify(report));

    expect(upload).toHaveBeenCalledOnce();
    expect(upload.mock.calls[0]![0].endpoint).toBe('https://otel-a.example.test/v1');
  });
});

function stubDenyResponse(hookPayload = payload()): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          await guardResponse(
            {
              status: 'completed',
              decision: 'deny',
              mode: 'enforce',
              matched: true,
              wouldBlock: false,
              wouldAsk: false,
              decisionSource: 'rule',
              assessment: null,
              rule: { pluginId: 'provon.guard.pii', action: 'block' },
              reason: 'Tool call blocked by Provon guardrail pii.',
              failure: null,
            },
            hookPayload,
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ),
  );
}

function stubDecisionResponse(decision: 'allow' | 'deny' | 'ask', hookPayload = payload()): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          await guardResponse(
            {
              status: 'completed',
              decision,
              mode: 'enforce',
              matched: decision !== 'allow',
              wouldBlock: decision === 'deny',
              wouldAsk: decision === 'ask',
              decisionSource: decision === 'allow' ? 'none' : 'rule',
              assessment: null,
              rule:
                decision === 'allow'
                  ? null
                  : {
                      pluginId:
                        decision === 'ask'
                          ? 'provon.guard.action-authorization'
                          : 'provon.guard.pii',
                      action: decision === 'ask' ? 'ask' : 'block',
                    },
              reason:
                decision === 'ask'
                  ? 'Action authorization requires confirmation.'
                  : decision === 'deny'
                    ? 'Tool call blocked by Provon guardrail pii.'
                    : null,
              failure: null,
            },
            hookPayload,
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ),
  );
}

describe('additional host hook contracts', () => {
  const antigravityPayload = JSON.stringify({
    hookEventName: 'PreToolUse',
    conversationId: 'conv_1',
    cwd: '/repo',
    workspacePaths: ['/repo'],
    toolCall: { id: 'tc_1', name: 'run_command', args: { CommandLine: 'rm -rf /' } },
  });

  it('answers Antigravity with bare decision/reason and normalizes toolCall payloads', async () => {
    stubDecisionResponse('deny', antigravityPayload);
    await dispatchGuard(['antigravity', 'preToolUse'], antigravityPayload);
    expect(JSON.parse(stdout)).toEqual({
      decision: 'deny',
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('emits an explicit allow for Antigravity so its default policy does not prompt', async () => {
    stubDecisionResponse('allow', antigravityPayload);
    await dispatchGuard(['antigravity', 'preToolUse'], antigravityPayload);
    expect(JSON.parse(stdout)).toEqual({ decision: 'allow' });
  });

  it('passes Antigravity ask through as a native confirmation', async () => {
    stubDecisionResponse('ask', antigravityPayload);
    await dispatchGuard(['antigravity', 'preToolUse'], antigravityPayload);
    expect(JSON.parse(stdout)).toEqual({
      decision: 'ask',
      reason: 'Action authorization requires confirmation.',
    });
  });

  it('answers Copilot CLI with permissionDecision and normalizes camelCase toolArgs', async () => {
    const copilotPayload = JSON.stringify({
      sessionId: 'session_1',
      cwd: '/repo',
      hook_event_name: 'preToolUse',
      toolName: 'shell',
      toolArgs: { command: 'rm -rf /' },
    });
    stubDecisionResponse('deny', copilotPayload);
    await dispatchGuard(['copilot', 'preToolUse'], copilotPayload);
    expect(JSON.parse(stdout)).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('passes ask through on Claude-format settings hosts', async () => {
    for (const source of ['codebuddy', 'droid', 'qwen', 'qoder']) {
      stdout = '';
      stubDecisionResponse('ask');
      await dispatchGuard([source, 'preToolUse'], payload());
      expect(JSON.parse(stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'ask',
          permissionDecisionReason: 'Action authorization requires confirmation.',
        },
      });
    }
  });

  it('uses the Pi-family block shape for Oh-My-Pi', async () => {
    stubDecisionResponse('deny', payload({ tool_name: 'bash' }));
    await dispatchGuard(['omp', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      block: true,
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  const hermesPayload = JSON.stringify({
    hook_event_name: 'pre_tool_call',
    tool_name: 'terminal',
    tool_input: { command: 'rm -rf /' },
    session_id: 'session_h',
    cwd: '/repo',
    profile: 'default',
    extra: {},
  });

  it('answers Hermes with action block and escalates ask to approval', async () => {
    stubDecisionResponse('deny', hermesPayload);
    await dispatchGuard(['hermes', 'preToolUse'], hermesPayload);
    expect(JSON.parse(stdout)).toEqual({
      action: 'block',
      message: 'Tool call blocked by Provon guardrail pii.',
    });

    stdout = '';
    stubDecisionResponse('ask', hermesPayload);
    await dispatchGuard(['hermes', 'preToolUse'], hermesPayload);
    expect(JSON.parse(stdout)).toEqual({
      action: 'approve',
      message: 'Action authorization requires confirmation.',
    });

    stdout = '';
    stubDecisionResponse('allow', hermesPayload);
    await dispatchGuard(['hermes', 'preToolUse'], hermesPayload);
    expect(stdout).toBe('');
  });

  it('answers Kimi Code in Claude format and downgrades ask to a denial', async () => {
    const kimiPayload = JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'session_k',
      cwd: '/repo',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /' },
    });
    stubDecisionResponse('deny', kimiPayload);
    await dispatchGuard(['kimi', 'preToolUse'], kimiPayload);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Tool call blocked by Provon guardrail pii.',
      },
    });

    stdout = '';
    stubDecisionResponse('ask', kimiPayload);
    await dispatchGuard(['kimi', 'preToolUse'], kimiPayload);
    const parsed = JSON.parse(stdout) as {
      hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
    };
    expect(parsed.hookSpecificOutput?.permissionDecision).toBe('deny');
    expect(parsed.hookSpecificOutput?.permissionDecisionReason).toContain('Kimi Code');
  });

  it('passes ask through for ZCode and MiniMax Code', async () => {
    const zcodePayload = JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'session_z',
      cwd: '/repo',
      tool_name: 'Write',
      tool_input: { file_path: '.env' },
    });
    stubDecisionResponse('ask', zcodePayload);
    await dispatchGuard(['zcode', 'preToolUse'], zcodePayload);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: 'Action authorization requires confirmation.',
      },
    });

    stdout = '';
    const minimaxPayload = JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'session_m',
      cwd: '/repo',
      tool_name: 'bash',
      tool_input: { command: 'rm -rf /' },
    });
    stubDecisionResponse('ask', minimaxPayload);
    await dispatchGuard(['minimax', 'preToolUse'], minimaxPayload);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: 'Action authorization requires confirmation.',
      },
    });
  });

  it('answers TRAE and WorkBuddy in Claude format including ask', async () => {
    const traePayload = JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'session_t',
      cwd: '/repo',
      workspace_roots: ['/repo'],
      tool_use_id: 'tool-t1',
      tool_name: 'RunCommand',
      tool_input: { command: 'rm -rf /' },
    });
    stubDecisionResponse('ask', traePayload);
    await dispatchGuard(['trae', 'preToolUse'], traePayload);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'ask',
        permissionDecisionReason: 'Action authorization requires confirmation.',
      },
    });

    stdout = '';
    const workbuddyPayload = JSON.stringify({
      hook_event_name: 'PreToolUse',
      session_id: 'session_w',
      cwd: '/repo',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /' },
    });
    stubDecisionResponse('deny', workbuddyPayload);
    await dispatchGuard(['workbuddy', 'preToolUse'], workbuddyPayload);
    expect(JSON.parse(stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Tool call blocked by Provon guardrail pii.',
      },
    });
  });
});
