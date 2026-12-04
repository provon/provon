import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import { decodeOtlpJson } from '@provon/observability/otlp/decode';

function recordRequests(
  requests: Request[],
  respond: (request: Request) => Response | Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return respond(request);
  };
}

/** Join captured stdout chunks and parse the CLI JSON envelope. `JSON.parse`
 * yields `unknown`; each call site supplies its expected envelope type argument
 * and backs it with `toMatchObject`/equality assertions, so no `as unknown as`
 * or `never` cast masks a missing field. */
function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

describe('provon ingest sync commands', () => {
  it('syncs Claude Code transcripts to public OTLP traces once', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-'));
    try {
      const sourceDir = join(tempDir, 'projects', 'repo');
      const stateDir = join(tempDir, 'state');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, 'session-1.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            uuid: 'user-1',
            sessionId: 'session-1',
            cwd: '/repo',
            timestamp: '2026-07-25T00:00:00.000Z',
            message: { role: 'user', content: 'Investigate failing tests' },
          }),
          JSON.stringify({
            type: 'assistant',
            uuid: 'assistant-1',
            parentUuid: 'user-1',
            sessionId: 'session-1',
            timestamp: '2026-07-25T00:00:01.000Z',
            message: {
              role: 'assistant',
              model: 'claude-sonnet-4',
              content: [
                { type: 'text', text: 'I will inspect the file.' },
                {
                  type: 'tool_use',
                  id: 'toolu-1',
                  name: 'Read',
                  input: { file_path: '/repo/src/app.ts' },
                },
              ],
              usage: { input_tokens: 10, output_tokens: 5 },
            },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const chunks: string[] = [];
      const env = { PROVON_SYNC_STATE_DIR: stateDir };
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env,
          fetch: recordRequests(requests, async (request) => {
            bodies.push(await request.json());
            return Response.json({ queued: true, jobId: 'ing_1' });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe('https://otel.provon.dev/v1/traces');
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk_cli');
      const resourceAttributes = (
        bodies[0] as {
          resourceSpans?: Array<{ resource?: { attributes?: Array<{ key?: string }> } }>;
        }
      ).resourceSpans?.[0]?.resource?.attributes;
      expect(resourceAttributes?.map((attribute) => attribute.key)).toEqual(
        expect.arrayContaining(['host.name', 'user.name', 'os.type', 'process.runtime.version']),
      );
      expect(bodies[0]).toMatchObject({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: expect.arrayContaining([
                  expect.objectContaining({
                    traceId: expect.stringMatching(/^[0-9a-f]{32}$/),
                    name: 'Claude Code session',
                  }),
                  expect.objectContaining({ name: 'call Read' }),
                ]),
              },
            ],
          },
        ],
      });
      expect(
        jsonOutput<{
          data: { uploadedFiles: number; uploadedPayloads: number; syncedTranscripts: unknown[] };
        }>(chunks).data,
      ).toMatchObject({
        uploadedFiles: 1,
        uploadedPayloads: 1,
        syncedTranscripts: [
          expect.objectContaining({ traceId: expect.stringMatching(/^[0-9a-f]{32}$/) }),
        ],
      });

      const secondRequests: Request[] = [];
      const secondChunks: string[] = [];
      const secondCode = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env,
          fetch: recordRequests(secondRequests, () =>
            Response.json({ queued: true, jobId: 'ing_2' }),
          ),
          stdout: (s) => secondChunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(secondCode).toBe(0);
      expect(secondRequests).toHaveLength(0);
      expect(jsonOutput<{ data: { skippedFiles: number } }>(secondChunks).data.skippedFiles).toBe(
        1,
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('syncs Codex-like and Pi-like transcript directories by file signatures', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-providers-'));
    try {
      const codexDir = join(tempDir, 'other-agent', 'codex-like-sessions');
      const piDir = join(tempDir, 'other-agent', 'pi-like-sessions');
      const stateDir = join(tempDir, 'state');
      await mkdir(codexDir, { recursive: true });
      await mkdir(piDir, { recursive: true });
      await writeFile(
        join(codexDir, 'rollout-1.jsonl'),
        [
          JSON.stringify({
            timestamp: '2026-07-25T00:00:00.000Z',
            type: 'session_meta',
            payload: { id: 'codex-session-1', cwd: '/repo' },
          }),
          JSON.stringify({
            timestamp: '2026-07-25T00:00:01.000Z',
            type: 'response_item',
            payload: {
              type: 'function_call',
              call_id: 'call-1',
              name: 'shell',
              arguments: '{"cmd":"pnpm test"}',
            },
          }),
        ].join('\n') + '\n',
      );
      await writeFile(
        join(piDir, 'pi-session-1.jsonl'),
        [
          JSON.stringify({
            type: 'session',
            version: 1,
            id: 'pi-session-1',
            timestamp: '2026-07-25T00:00:00.000Z',
            cwd: '/repo',
          }),
          JSON.stringify({
            type: 'message',
            id: 'msg-1',
            timestamp: '2026-07-25T00:00:01.000Z',
            message: {
              role: 'user',
              content: [{ type: 'text', text: 'Show package.json.' }],
              timestamp: 1784937601000,
            },
          }),
          JSON.stringify({
            type: 'message',
            id: 'msg-2',
            parentId: 'msg-1',
            timestamp: '2026-07-25T00:00:02.000Z',
            message: {
              role: 'assistant',
              content: [
                { type: 'thinking', thinking: 'Need to inspect the file with bash.' },
                {
                  type: 'toolCall',
                  id: 'toolu_pi_cli',
                  name: 'bash',
                  arguments: { command: 'cat package.json' },
                },
              ],
              timestamp: 1784937602000,
            },
          }),
          JSON.stringify({
            type: 'message',
            id: 'msg-3',
            parentId: 'msg-2',
            timestamp: '2026-07-25T00:00:03.000Z',
            message: {
              role: 'toolResult',
              toolCallId: 'toolu_pi_cli',
              toolName: 'bash',
              content: [{ type: 'text', text: '{"name":"demo"}' }],
              timestamp: 1784937603000,
            },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const env = {
        PROVON_SYNC_STATE_DIR: stateDir,
        PROVON_OTEL_URL: 'https://otel.example.test/v1',
      };
      const fetchImpl = recordRequests(requests, async (request) => {
        bodies.push(await request.json());
        return Response.json({ queued: true, jobId: `ing_${requests.length}` });
      });

      const codexChunks: string[] = [];
      const codexCode = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', codexDir, '--once'],
        {
          env,
          fetch: fetchImpl,
          stdout: (s) => codexChunks.push(s),
          stderr: () => undefined,
        },
      );
      const piChunks: string[] = [];
      const piCode = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', piDir, '--once'],
        {
          env,
          fetch: fetchImpl,
          stdout: (s) => piChunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(codexCode).toBe(0);
      expect(piCode).toBe(0);
      expect(requests.map((request) => request.url)).toEqual([
        'https://otel.example.test/v1/traces',
        'https://otel.example.test/v1/traces',
      ]);
      expect(bodies[0]).toMatchObject({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: expect.arrayContaining([expect.objectContaining({ name: 'Codex session' })]),
              },
            ],
          },
        ],
      });
      expect(bodies[1]).toMatchObject({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: expect.arrayContaining([
                  expect.objectContaining({ name: 'Pi Agent session' }),
                  expect.objectContaining({ name: 'reasoning' }),
                  expect.objectContaining({ name: 'call bash' }),
                  expect.objectContaining({ name: 'result toolu_pi_cli' }),
                ]),
              },
            ],
          },
        ],
      });
      expect(jsonOutput<{ data: { source: string } }>(codexChunks).data.source).toBe('codex');
      expect(jsonOutput<{ data: { source: string } }>(piChunks).data.source).toBe('pi');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('syncs Codex rollout semantics without injected context noise', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-codex-semantics-'));
    try {
      const sourceDir = join(tempDir, 'codex', 'sessions', '2026', '03', '30');
      const stateDir = join(tempDir, 'state');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, 'rollout-semantics.jsonl'),
        [
          JSON.stringify({
            timestamp: '2026-03-30T05:38:34.432Z',
            type: 'session_meta',
            payload: { id: 'codex-session-semantics', cwd: '/workspace/project' },
          }),
          JSON.stringify({
            timestamp: '2026-03-30T05:38:34.500Z',
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: [
                { type: 'input_text', text: '<environment_context>metadata</environment_context>' },
              ],
            },
          }),
          JSON.stringify({
            timestamp: '2026-03-30T05:38:34.725Z',
            type: 'response_item',
            payload: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: 'create one focused commit' }],
            },
          }),
          JSON.stringify({
            timestamp: '2026-03-30T05:38:45.000Z',
            type: 'event_msg',
            payload: { type: 'agent_reasoning', text: 'Reviewing the changed files' },
          }),
          JSON.stringify({
            timestamp: '2026-03-30T05:38:50.441Z',
            type: 'response_item',
            payload: {
              type: 'function_call',
              name: 'update_plan',
              call_id: 'call_A',
              arguments: '{"explanation":"review and commit"}',
            },
          }),
          JSON.stringify({
            timestamp: '2026-03-30T05:38:50.585Z',
            type: 'response_item',
            payload: { type: 'function_call_output', call_id: 'call_A', output: 'Plan updated' },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env: {
            PROVON_SYNC_STATE_DIR: stateDir,
            PROVON_API_URL: 'http://127.0.0.1:3000',
          },
          fetch: recordRequests(requests, async (request) => {
            bodies.push(await request.json());
            return Response.json({ queued: true, jobId: 'ing_codex_semantics' });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(requests[0]?.url).toBe('http://127.0.0.1:3000/v1/traces');
      expect(decodeOtlpJson(bodies[0]).spans.map((span) => span.name)).toEqual(
        expect.arrayContaining([
          'Codex session',
          'user message',
          'reasoning',
          'call update_plan',
          'result call_A',
        ]),
      );
      expect(JSON.stringify(bodies[0])).not.toContain('environment_context');
      expect(
        jsonOutput<{ data: { syncedTranscripts: Array<{ warnings: string[] }> } }>(chunks).data
          .syncedTranscripts[0]?.warnings,
      ).toEqual(['Line 2: dropped Codex injected context message.']);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('syncs Claude Code parent transcripts without embedded sidechain rows', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-claude-sidechain-'));
    try {
      const sourceDir = join(tempDir, 'projects', 'repo');
      const stateDir = join(tempDir, 'state');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, 'parent-session.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            uuid: 'parent-user',
            parentUuid: null,
            isSidechain: false,
            sessionId: 'parent-session',
            cwd: '/repo',
            timestamp: '2026-03-06T14:15:22.394Z',
            message: { role: 'user', content: 'fix the flaky retry test' },
          }),
          JSON.stringify({
            type: 'assistant',
            uuid: 'parent-assistant',
            parentUuid: 'parent-user',
            isSidechain: false,
            sessionId: 'parent-session',
            timestamp: '2026-03-06T14:15:30.000Z',
            message: {
              role: 'assistant',
              model: 'claude-opus-4-6',
              content: [
                { type: 'thinking', thinking: 'check the retry module' },
                { type: 'text', text: 'Looking at retry.py now.' },
                {
                  type: 'tool_use',
                  id: 'toolu_01A',
                  name: 'Read',
                  input: { file_path: 'retry.py' },
                },
              ],
            },
          }),
          JSON.stringify({
            type: 'assistant',
            uuid: 'sidechain-assistant',
            parentUuid: 'parent-user',
            isSidechain: true,
            sessionId: 'parent-session',
            agentId: 'agent-sidechain',
            timestamp: '2026-03-06T14:15:31.000Z',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'Sidechain work should not appear in parent.' }],
            },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env: { PROVON_SYNC_STATE_DIR: stateDir },
          fetch: recordRequests(requests, async (request) => {
            bodies.push(await request.json());
            return Response.json({ queued: true, jobId: 'ing_claude_parent' });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(decodeOtlpJson(bodies[0]).spans.map((span) => span.name)).toEqual(
        expect.arrayContaining([
          'Claude Code session',
          'reasoning',
          'assistant message',
          'call Read',
        ]),
      );
      expect(JSON.stringify(bodies[0])).toContain('check the retry module');
      expect(JSON.stringify(bodies[0])).not.toContain('Sidechain work should not appear in parent');
      expect(
        jsonOutput<{ data: { syncedTranscripts: Array<{ warnings: string[] }> } }>(chunks).data
          .syncedTranscripts[0]?.warnings,
      ).toEqual(['Line 3: dropped Claude Code sidechain record.']);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('syncs Claude Code cleanup transcripts without meta command noise', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-claude-cleanup-'));
    try {
      const sourceDir = join(tempDir, 'projects', 'repo');
      const stateDir = join(tempDir, 'state');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, 'cleanup-session.jsonl'),
        [
          'not-json',
          JSON.stringify({
            type: 'user',
            uuid: 'u1',
            sessionId: 'cleanup-session',
            timestamp: '2026-01-01T00:00:00.000Z',
            message: { role: 'user', content: 'summarize the change' },
          }),
          JSON.stringify({
            type: 'user',
            uuid: 'u2',
            sessionId: 'cleanup-session',
            isMeta: true,
            timestamp: '2026-01-01T00:00:01.000Z',
            message: { role: 'user', content: '<command-name>/clear</command-name>' },
          }),
          JSON.stringify({
            type: 'assistant',
            uuid: 'a1',
            sessionId: 'cleanup-session',
            isSidechain: true,
            timestamp: '2026-01-01T00:00:02.000Z',
            message: { role: 'assistant', content: [{ type: 'text', text: 'subagent transport' }] },
          }),
          JSON.stringify({
            type: 'assistant',
            uuid: 'a2',
            sessionId: 'cleanup-session',
            timestamp: '2026-01-01T00:00:03.000Z',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'The retry behavior now uses bounded backoff.' }],
            },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env: { PROVON_SYNC_STATE_DIR: stateDir },
          fetch: recordRequests(requests, async (request) => {
            bodies.push(await request.json());
            return Response.json({ queued: true, jobId: 'ing_claude_cleanup' });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      const bodyJson = JSON.stringify(bodies[0]);
      const warnings =
        jsonOutput<{ data: { syncedTranscripts: Array<{ warnings: string[] }> } }>(chunks).data
          .syncedTranscripts[0]?.warnings ?? [];

      expect(code).toBe(0);
      expect(decodeOtlpJson(bodies[0]).spans.map((span) => span.name)).toEqual(
        expect.arrayContaining(['Claude Code session', 'user message', 'assistant message']),
      );
      expect(bodyJson).toContain('summarize the change');
      expect(bodyJson).toContain('bounded backoff');
      expect(bodyJson).not.toContain('command-name');
      expect(bodyJson).not.toContain('subagent transport');
      expect(warnings.some((warning) => warning.includes('invalid JSON'))).toBe(true);
      expect(warnings).toEqual(
        expect.arrayContaining([
          'Line 3: dropped Claude Code noise user record.',
          'Line 4: dropped Claude Code sidechain record.',
        ]),
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('syncs standalone Claude Code subagent transcripts under the agent id', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-claude-subagent-'));
    try {
      const sourceDir = join(tempDir, 'projects', 'repo', 'parent-session', 'subagents');
      const stateDir = join(tempDir, 'state');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, 'agent-agent-123.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            uuid: 'subagent-user',
            isSidechain: true,
            sessionId: 'parent-session-a',
            agentId: 'agent-123',
            timestamp: '2026-03-06T14:15:22.394Z',
            message: { role: 'user', content: 'inspect retry.py' },
          }),
          JSON.stringify({
            type: 'assistant',
            uuid: 'subagent-assistant',
            parentUuid: 'subagent-user',
            isSidechain: true,
            sessionId: 'parent-session-b',
            agentId: 'agent-123',
            timestamp: '2026-03-06T14:15:30.000Z',
            message: {
              role: 'assistant',
              model: 'claude-opus-4-6',
              content: [{ type: 'text', text: 'The retry code is in retry.py.' }],
            },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env: { PROVON_SYNC_STATE_DIR: stateDir },
          fetch: recordRequests(requests, async (request) => {
            bodies.push(await request.json());
            return Response.json({ queued: true, jobId: 'ing_claude_subagent' });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      expect(code).toBe(0);
      expect(JSON.stringify(bodies[0])).toContain('claude-code:agent-123');
      expect(JSON.stringify(bodies[0])).not.toContain('claude-code:parent-session-a');
      expect(
        jsonOutput<{ data: { syncedTranscripts: Array<{ conversationId: string }> } }>(chunks).data
          .syncedTranscripts[0]?.conversationId,
      ).toBe('claude-code:agent-123');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('syncs Pi cleanup transcripts with images and failed tool results', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-pi-cleanup-'));
    try {
      const sourceDir = join(tempDir, 'pi', 'agent', 'sessions', '-home-test-user-pi-notes');
      const stateDir = join(tempDir, 'state');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, '20260724_pi-cleanup.jsonl'),
        [
          JSON.stringify({
            type: 'session',
            version: 3,
            id: 'pi-cleanup-session',
            timestamp: '2026-07-24T07:00:00.000Z',
            cwd: '/home/test-user/pi-notes',
          }),
          JSON.stringify({
            type: 'session_info',
            id: 'session-info',
            timestamp: '2026-07-24T07:00:00.100Z',
            name: 'cleanup session',
          }),
          JSON.stringify({
            type: 'message',
            id: 'user-with-image',
            timestamp: '2026-07-24T07:00:01.000Z',
            message: {
              role: 'user',
              content: [
                { type: 'text', text: 'Summarize the screenshot I attached.' },
                { type: 'image', data: 'AAAA', mimeType: 'image/png' },
              ],
              timestamp: 1784876401000,
            },
          }),
          '{"type":"message"',
          JSON.stringify({
            type: 'custom_message',
            id: 'custom-noise',
            timestamp: '2026-07-24T07:00:02.000Z',
            customType: 'todos',
            content: 'Extension-injected reminder.',
            display: false,
          }),
          JSON.stringify({
            type: 'message',
            id: 'assistant-tool',
            parentId: 'user-with-image',
            timestamp: '2026-07-24T07:00:03.000Z',
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'toolCall',
                  id: 'toolu_pi_err',
                  name: 'read',
                  arguments: { path: 'screenshot.png' },
                },
              ],
              provider: 'anthropic',
              model: 'claude-sonnet-5',
              stopReason: 'toolUse',
              timestamp: 1784876403000,
            },
          }),
          JSON.stringify({
            type: 'message',
            id: 'tool-error',
            parentId: 'assistant-tool',
            timestamp: '2026-07-24T07:00:04.000Z',
            message: {
              role: 'toolResult',
              toolCallId: 'toolu_pi_err',
              toolName: 'read',
              content: [{ type: 'text', text: 'File not found: screenshot.png' }],
              isError: true,
              timestamp: 1784876404000,
            },
          }),
          JSON.stringify({
            type: 'message',
            id: 'assistant-final',
            parentId: 'tool-error',
            timestamp: '2026-07-24T07:00:06.000Z',
            message: {
              role: 'assistant',
              content: [
                {
                  type: 'text',
                  text: 'I could not find the screenshot; could you re-attach it?',
                },
              ],
              provider: 'anthropic',
              model: 'claude-sonnet-5',
              stopReason: 'stop',
              timestamp: 1784876406000,
            },
          }),
          JSON.stringify({
            type: 'message',
            id: 'orphan-result',
            parentId: 'assistant-final',
            timestamp: '2026-07-24T07:00:07.000Z',
            message: {
              role: 'toolResult',
              toolCallId: 'toolu_pi_gone',
              toolName: 'bash',
              content: [{ type: 'text', text: 'stale output' }],
              isError: false,
              timestamp: 1784876407000,
            },
          }),
        ].join('\n') + '\n',
      );

      const requests: Request[] = [];
      const bodies: unknown[] = [];
      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env: { PROVON_SYNC_STATE_DIR: stateDir },
          fetch: recordRequests(requests, async (request) => {
            bodies.push(await request.json());
            return Response.json({ queued: true, jobId: 'ing_pi_cleanup' });
          }),
          stdout: (s) => chunks.push(s),
          stderr: () => undefined,
        },
      );

      const bodyJson = JSON.stringify(bodies[0]);
      const warnings =
        jsonOutput<{ data: { syncedTranscripts: Array<{ warnings: string[] }> } }>(chunks).data
          .syncedTranscripts[0]?.warnings ?? [];

      expect(code).toBe(0);
      expect(decodeOtlpJson(bodies[0]).spans.map((span) => span.name)).toEqual(
        expect.arrayContaining([
          'Pi Agent session',
          'user message',
          'call read',
          'result toolu_pi_err',
          'assistant message',
        ]),
      );
      expect(bodyJson).toContain('Summarize the screenshot I attached.\\n[image]');
      expect(bodyJson).toContain('Error: File not found: screenshot.png');
      expect(bodyJson).toContain('tool_error');
      expect(bodyJson).toContain('could you re-attach it');
      expect(bodyJson).not.toContain('Extension-injected reminder');
      expect(bodyJson).not.toContain('stale output');
      expect(warnings.some((warning) => warning.includes('invalid JSON'))).toBe(true);
      expect(warnings).toEqual(
        expect.arrayContaining(['Dropped orphan Pi tool result for "toolu_pi_gone".']),
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('fails the command when every transcript upload is rejected', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-sync-fail-'));
    try {
      const sourceDir = join(tempDir, 'projects', 'repo');
      await mkdir(sourceDir, { recursive: true });
      await writeFile(
        join(sourceDir, 'session-1.jsonl'),
        `${JSON.stringify({
          type: 'user',
          uuid: 'user-1',
          sessionId: 'session-1',
          cwd: '/repo',
          timestamp: '2026-07-25T00:00:00.000Z',
          message: { role: 'user', content: 'Investigate failing tests' },
        })}\n`,
      );

      const chunks: string[] = [];
      const code = await runCli(
        ['--api-key', 'sk_cli', '--project', 'project_1', 'ingest', 'sync', sourceDir, '--once'],
        {
          env: { PROVON_SYNC_STATE_DIR: join(tempDir, 'state') },
          fetch: recordRequests([], () =>
            Response.json(
              { error: { code: 'UNAUTHORIZED', message: 'invalid key' } },
              { status: 401 },
            ),
          ),
          stdout: () => undefined,
          stderr: (chunk) => chunks.push(chunk),
        },
      );

      expect(code).toBe(7);
      expect(jsonOutput(chunks)).toMatchObject({
        ok: false,
        error: {
          code: 'ingest.sync.upload_failed',
          retryable: true,
          details: { uploadedFiles: 0 },
        },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
