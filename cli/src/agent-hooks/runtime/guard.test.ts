import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatchGuard } from './guard.js';

vi.mock('../../ingest/otlp-upload.js', () => ({
  postOtlpTraces: vi.fn(async () => undefined),
}));

import { postOtlpTraces } from '../../ingest/otlp-upload.js';

const upload = vi.mocked(postOtlpTraces);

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

let stdout: string;

beforeEach(() => {
  stdout = '';
  process.env.PROVON_TRACE_SYNC = '1';
  process.env.PROVON_TRACE_CONFIG = config();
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
  delete process.env.PROVON_GUARD_REPORT;
});

describe('guard hook dispatch', () => {
  it('denies with Claude/Codex JSON and uploads evidence', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: { body?: string }) =>
        new Response(
          JSON.stringify({
            decision: 'deny',
            mode: 'enforce',
            matched: true,
            wouldBlock: false,
            rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'block' },
            reason: 'Tool call blocked by Provon guardrail tool-call-denylist.',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], payload());

    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/v1/guardrails/evaluate');
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body!)).toEqual({
      stage: 'pre_tool_use',
      endpoint: 'chat-completions',
      body: {
        messages: [
          {
            role: 'assistant',
            tool_calls: [
              {
                type: 'function',
                function: { name: 'Bash', arguments: '{"command":"rm -rf /"}' },
              },
            ],
          },
        ],
      },
      source: 'claude',
      sessionId: 'session_1',
      cwd: '/repo',
    });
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
  });

  it('allows silently when the policy allows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              decision: 'allow',
              mode: 'enforce',
              matched: false,
              wouldBlock: false,
              rule: null,
              reason: null,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
      ),
    );

    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(stdout).toBe('');
    expect(upload).not.toHaveBeenCalled();
  });

  it('reports audit matches without denying', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              decision: 'allow',
              mode: 'audit',
              matched: true,
              wouldBlock: true,
              rule: { pluginId: 'provon.guard.tool-call-denylist', action: 'audit' },
              reason: 'Audit only: tool-call-denylist would block this tool call.',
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

  it('denies on an authentication error regardless of fail mode', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"forbidden"}', { status: 403 })),
    );
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain(
      'guardrails:evaluate',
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
          JSON.stringify({
            decision: 'allow',
            mode: 'enforce',
            matched: false,
            wouldBlock: false,
            rule: null,
            reason: null,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await dispatchGuard(['claude', 'PreToolUse'], JSON.stringify({ command: 'rm -rf /tmp/x' }));

    const request = JSON.parse(fetchMock.mock.calls[0]![1]!.body!);
    expect(request.body.messages[0].tool_calls[0].function).toEqual({
      name: 'Bash',
      arguments: '{"command":"rm -rf /tmp/x"}',
    });
  });

  it('denies when the baked config has no project API key', async () => {
    process.env.PROVON_TRACE_CONFIG = JSON.stringify({
      project_id: 'project_1',
      api_url: 'https://api.example.test',
      otel_url: 'https://otel.example.test/v1',
    });
    vi.stubGlobal('fetch', vi.fn());
    await dispatchGuard(['claude', 'PreToolUse'], payload());
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason).toContain(
      'no project API key',
    );
  });

  it('fails closed when configured to deny on errors', async () => {
    process.env.PROVON_TRACE_CONFIG = config({ guard_fail_mode: 'closed' });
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
            JSON.stringify({
              decision: 'deny',
              mode: 'enforce',
              matched: true,
              wouldBlock: false,
              rule: { pluginId: 'provon.guard.pii', action: 'block' },
              reason: 'Tool call blocked by Provon guardrail pii.',
            }),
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
    stubDenyResponse();
    await dispatchGuard(['opencode', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      decision: 'deny',
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('uses the dsh pre-execute deny shape for generated plugins', async () => {
    stubDenyResponse();
    await dispatchGuard(['dsh', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      kind: 'deny',
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });

  it('uses the Pi block shape for generated extensions', async () => {
    stubDenyResponse();
    await dispatchGuard(['pi', 'preToolUse'], payload({ tool_name: 'bash' }));
    expect(JSON.parse(stdout)).toEqual({
      block: true,
      reason: 'Tool call blocked by Provon guardrail pii.',
    });
  });
});

function stubDenyResponse(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            decision: 'deny',
            mode: 'enforce',
            matched: true,
            wouldBlock: false,
            rule: { pluginId: 'provon.guard.pii', action: 'block' },
            reason: 'Tool call blocked by Provon guardrail pii.',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    ),
  );
}
