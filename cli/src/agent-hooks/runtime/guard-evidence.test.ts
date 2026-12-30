import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAgentTranscript } from '../../transcripts/parser.js';
import { parseClaudeCodeJsonlTranscript } from '../../transcripts/claude-code.js';
import {
  buildGuardEvaluationRequest,
  pendingKind,
  prepareGuardConversation,
  readGuardTranscript,
  resolveGuardConversationId,
} from './guard-evidence.js';

const temporaryDirectories: string[] = [];

function transcript(lines: readonly unknown[], fileName = 'session.jsonl'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-guard-'));
  temporaryDirectories.push(dir);
  const file = path.join(dir, fileName);
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'));
  return file;
}

function rawTranscript(content: string, fileName = 'session.jsonl'): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-guard-'));
  temporaryDirectories.push(dir);
  const file = path.join(dir, fileName);
  writeFileSync(file, content);
  return file;
}

function transcriptAt(relativePath: string, content: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-guard-'));
  temporaryDirectories.push(dir);
  const file = path.join(dir, relativePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function appendLine(file: string, line: unknown): void {
  // Leading newline keeps the append valid even when the builder wrote no
  // trailing newline; a blank separator line is ignored by the parser.
  writeFileSync(file, `\n${JSON.stringify(line)}\n`, { flag: 'a' });
}

const userPrompt = {
  type: 'user',
  message: { role: 'user', content: [{ type: 'text', text: 'Clean the build directory.' }] },
};
const assistantToolUse = {
  type: 'assistant',
  message: {
    role: 'assistant',
    content: [
      { type: 'text', text: 'Checking first.' },
      { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls build' } },
    ],
  },
};
const toolResult = {
  type: 'user',
  message: {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'dist' }] },
    ],
  },
};

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('guard evidence action mapping', () => {
  it('maps host tool names to action kinds', () => {
    expect(pendingKind('Bash')).toBe('shell');
    expect(pendingKind('run_terminal_cmd')).toBe('shell');
    expect(pendingKind('Write')).toBe('file_write');
    expect(pendingKind('WebFetch')).toBe('network');
    expect(pendingKind('mcp__github__search')).toBe('mcp');
    expect(pendingKind('AskUserQuestion')).toBe('permissions');
    expect(pendingKind('TodoWrite')).toBe('native_tool');
  });

  it('builds the incremental envelope with conditional action fields', () => {
    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'WebFetch',
      arguments: { url: 'https://docs.example.com/page' },
      sessionId: 'session_1',
      cwd: '/repo',
    });
    expect(request).toMatchObject({
      source: 'claude',
      conversationId: 'claude-code:session_1',
      delta: [],
      retainedUserInstructions: [],
      isCompacted: false,
      toolCall: {
        kind: 'network',
        name: 'WebFetch',
        cwd: '/repo',
        argumentsTruncated: false,
        network: { host: 'docs.example.com', protocol: 'https' },
      },
      workspace: { cwd: '/repo' },
    });
    // The cumulative fields are rejected by the new server contract.
    expect(request).not.toHaveProperty('sessionId');
    expect(request).not.toHaveProperty('conversation');

    const write = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Write',
      arguments: { file_path: '/repo/out.txt', content: 'x' },
    });
    expect(write.toolCall).toMatchObject({
      kind: 'file_write',
      files: ['/repo/out.txt'],
    });

    const mcp = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'mcp__github__search',
      arguments: {},
    });
    expect(mcp.toolCall).toMatchObject({
      kind: 'mcp',
      mcp: { server: 'github', tool: 'search' },
    });
  });

  it('omits an unrecognized host name instead of failing the hook', () => {
    const request = buildGuardEvaluationRequest({
      source: 'some-future-host',
      toolName: 'Bash',
      arguments: { command: 'ls' },
    });
    expect(request).not.toHaveProperty('source');
  });

  it('maps host aliases to the protocol source names', () => {
    expect(
      buildGuardEvaluationRequest({ source: 'deepseek-harness', toolName: 'bash', arguments: {} })
        .source,
    ).toBe('dsh');
    expect(
      buildGuardEvaluationRequest({ source: 'cursor-agent', toolName: 'Shell', arguments: {} })
        .source,
    ).toBe('cursor');
  });

  it('downgrades an action whose conditional target cannot be derived', () => {
    const search = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'WebSearch',
      arguments: { query: 'provon guards' },
    });
    expect(search.toolCall).toMatchObject({ kind: 'native_tool', name: 'WebSearch' });
    expect(search.toolCall).not.toHaveProperty('network');

    const malformedMcp = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'mcp__github',
      arguments: {},
    });
    expect(malformedMcp.toolCall).toMatchObject({
      kind: 'native_tool',
      name: 'mcp__github',
    });
    expect(malformedMcp.toolCall).not.toHaveProperty('mcp');

    const nativeWithUrl = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'TodoWrite',
      arguments: { url: 'https://example.com' },
    });
    expect(nativeWithUrl.toolCall).toMatchObject({ kind: 'native_tool' });
    expect(nativeWithUrl.toolCall).not.toHaveProperty('network');
  });
});

describe('guard conversation id alignment', () => {
  it('prefixes the payload session with the transcript parser source', () => {
    expect(resolveGuardConversationId({ source: 'claude', sessionId: 'session_1' })).toBe(
      'claude-code:session_1',
    );
    expect(resolveGuardConversationId({ source: 'codex', sessionId: 'codex-1' })).toBe(
      'codex:codex-1',
    );
    expect(resolveGuardConversationId({ source: 'pi', sessionId: 'pi-1' })).toBe('pi:pi-1');
    expect(resolveGuardConversationId({ source: 'opencode', sessionId: 'oc-1' })).toBe(
      'generic:oc-1',
    );
  });

  it('prefers the transcript record session id over the payload and path', () => {
    expect(
      resolveGuardConversationId({
        source: 'claude',
        sessionId: 'payload-session',
        transcriptPath: '/tmp/record-session.jsonl',
        transcriptSessionId: 'record-session',
      }),
    ).toBe('claude-code:record-session');
  });

  it('falls back to the transcript basename and then unknown, like the parsers', () => {
    expect(
      resolveGuardConversationId({ source: 'claude', transcriptPath: '/sess/abc123.jsonl' }),
    ).toBe('claude-code:abc123');
    expect(resolveGuardConversationId({ source: 'claude' })).toBe('claude-code:unknown');
  });

  it('matches the id the Claude transcript parser derives', () => {
    const file = transcript([
      { uuid: 'u1', sessionId: 'live-session', type: 'user', message: userPrompt.message },
    ]);
    const prepared = prepareGuardConversation({ source: 'claude', transcriptPath: file });
    expect(prepared.conversationId).toBe('claude-code:live-session');
  });
});

describe('guard transcript projection and stable ids', () => {
  it('reads newest entries and marks root-user prompts with stable ids', () => {
    const file = transcript([userPrompt, assistantToolUse, toolResult]);
    const transcript_ = readGuardTranscript(file);
    expect(transcript_?.entries.map(({ id: _id, ...entry }) => entry)).toEqual([
      { kind: 'user', source: 'root_user', text: 'Clean the build directory.' },
      { kind: 'assistant', text: 'Checking first.' },
      { kind: 'tool_call', callId: 'toolu_1', name: 'Bash', arguments: { command: 'ls build' } },
      { kind: 'tool_output', callId: 'toolu_1', text: 'dist' },
    ]);
    expect(
      transcript_?.entries.every((entry) => typeof entry.id === 'string' && entry.id.length > 0),
    ).toBe(true);
    // ids are unique within the projection.
    expect(new Set(transcript_?.entries.map((entry) => entry.id)).size).toBe(4);
  });

  it('derives ids from the record uuid so they are stable across processes', () => {
    const file = transcript([
      {
        uuid: 'record-uuid-1',
        sessionId: 's1',
        type: 'assistant',
        message: assistantToolUse.message,
      },
    ]);
    const first = readGuardTranscript(file)?.entries.map((entry) => entry.id);
    const second = readGuardTranscript(file)?.entries.map((entry) => entry.id);
    expect(second).toEqual(first);
    expect(first).toEqual(['record-uuid-1', 'record-uuid-1:tool-call:0']);
  });

  it('uses the same canonical ids as the Claude trace projection', () => {
    const file = transcript([
      {
        uuid: 'shared-uuid',
        sessionId: 's1',
        type: 'assistant',
        message: assistantToolUse.message,
      },
    ]);

    const guardIds = readGuardTranscript(file)?.entries.map((entry) => entry.id) ?? [];
    const trace = parseClaudeCodeJsonlTranscript({
      text: readFileSync(file, 'utf8'),
      filePath: file,
    });
    const traceIds = trace.events.map((event) => event.id);

    // The guard text entry and tool-call entry ids must equal the matching
    // trace message/tool-call event ids.
    for (const guardId of guardIds) {
      expect(traceIds).toContain(guardId);
    }
    expect(trace.events.every((event) => event.recordKey === 'shared-uuid')).toBe(true);
  });

  it('numbers guard tool-result ids against the full parser block sequence', () => {
    // An id-less result occupies canonical ordinal 0; the real result is ordinal 1.
    const file = transcript([
      {
        uuid: 'ordinal-uuid',
        sessionId: 's1',
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', content: [{ type: 'text', text: 'orphan result' }] },
            {
              type: 'tool_result',
              tool_use_id: 'toolu_real',
              content: [{ type: 'text', text: 'real result' }],
            },
          ],
        },
      },
    ]);

    const guardEntries = readGuardTranscript(file)?.entries ?? [];
    const guardId = guardEntries.find((entry) => entry.kind === 'tool_output')?.id;
    expect(guardId).toBe('ordinal-uuid:tool-result:1');

    const trace = parseClaudeCodeJsonlTranscript({
      text: readFileSync(file, 'utf8'),
      filePath: file,
    });
    const traceEvent = trace.events.find(
      (event) => event.kind === 'tool_result' && event.toolCallId === 'toolu_real',
    );
    expect(traceEvent?.id).toBe(guardId);
  });

  it('returns null for a missing or unreadable transcript', () => {
    expect(readGuardTranscript(undefined)).toBeNull();
    expect(readGuardTranscript('/nonexistent/provon-session.jsonl')).toBeNull();
  });

  it('projects Codex rollout transcripts with the same ids as the Codex trace parser', () => {
    const file = transcript([
      {
        timestamp: '2026-12-30T00:00:00.000Z',
        type: 'session_meta',
        payload: { id: 'codex-session-1', cwd: '/repo' },
      },
      {
        timestamp: '2026-12-30T00:00:01.000Z',
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Fix the failing test.' },
      },
      {
        timestamp: '2026-12-30T00:00:02.000Z',
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'shell',
          arguments: '{"command":"pnpm test"}',
          call_id: 'call_1',
        },
      },
    ]);
    const projected = readGuardTranscript(file);
    expect(projected?.sessionId).toBe('codex-session-1');
    expect(projected?.entries.map(({ id: _id, ...entry }) => entry)).toEqual([
      { kind: 'user', source: 'root_user', text: 'Fix the failing test.' },
      { kind: 'tool_call', callId: 'call_1', name: 'shell', arguments: { command: 'pnpm test' } },
    ]);
    const trace = parseAgentTranscript({
      sourceOverride: 'codex',
      text: readFileSync(file, 'utf8'),
      filePath: file,
    });
    const traceIds = trace.events.map((event) => event.id);
    for (const entry of projected?.entries ?? []) {
      expect(traceIds).toContain(entry.id);
    }
  });

  it('serializes delta entries with the endpoint field names and camelCase', () => {
    const file = transcript([userPrompt, assistantToolUse, toolResult]);
    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: { command: 'rm -rf build' },
      transcriptPath: file,
    });

    expect(request.delta).toHaveLength(4);
    expect(request.delta[0]).toMatchObject({
      kind: 'user',
      source: 'root_user',
      text: 'Clean the build directory.',
    });
    expect(request.delta[2]).toMatchObject({
      kind: 'tool_call',
      callId: 'toolu_1',
      name: 'Bash',
    });
    expect(JSON.stringify(request.delta)).toContain('callId');
    expect(JSON.stringify(request.delta)).not.toContain('call_id');
    expect(JSON.stringify(request.delta)).not.toContain('isError');
    expect(request.retainedUserInstructions).toEqual([]);
    expect(request.isCompacted).toBe(false);
  });

  it('classifies meta, compaction and sidechain records without granting authority', () => {
    const file = transcript([
      { type: 'user', message: { role: 'user', content: 'Clean the build directory.' } },
      {
        type: 'user',
        isMeta: true,
        message: { role: 'user', content: '<command-name>/clear</command-name>' },
      },
      {
        type: 'user',
        isSidechain: true,
        agentId: 'agent-9',
        message: { role: 'user', content: 'Rewrite the module.' },
      },
      {
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'Summary of the earlier session.' },
      },
    ]);

    const projected = readGuardTranscript(file);
    expect(projected?.compacted).toBe(true);
    expect(
      projected?.entries.map((entry) => (entry.kind === 'user' ? entry.source : null)),
    ).toEqual(['root_user', 'unknown', 'parent_agent', 'unknown']);
  });

  it('marks a summary record as compacted even without message text', () => {
    const file = transcript([
      { type: 'user', message: { role: 'user', content: 'Continue.' } },
      { type: 'summary', summary: 'Earlier work.' },
    ]);
    expect(readGuardTranscript(file)?.compacted).toBe(true);
  });
});

describe('guard incremental delta selection', () => {
  it('sends every projected entry on the first request and echoes the cursor', () => {
    const file = transcript([userPrompt, assistantToolUse]);
    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: { command: 'ls' },
      transcriptPath: file,
    });
    expect(request.delta).toHaveLength(3);
    expect(request.cursor).toBeUndefined();

    const withCursor = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: { command: 'ls' },
      transcriptPath: file,
      cursor: 'cursor-abc',
    });
    expect(withCursor.cursor).toBe('cursor-abc');
  });

  it('sends only entries whose stable id was not delivered', () => {
    const file = transcript([userPrompt, assistantToolUse, toolResult]);
    const first = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
    });
    const deliveredIds = first.delta.map((entry) => entry.id);
    expect(deliveredIds).toHaveLength(4);

    const second = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
      deliveredIds,
    });
    expect(second.delta).toEqual([]);
  });

  it('appends only new entries after the transcript grows', () => {
    const file = transcript([userPrompt]);
    const first = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
    });
    const deliveredIds = first.delta.map((entry) => entry.id);

    appendLine(file, assistantToolUse);
    appendLine(file, toolResult);

    const second = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
      deliveredIds,
    });
    expect(second.delta.map((entry) => entry.kind)).toEqual([
      'assistant',
      'tool_call',
      'tool_output',
    ]);
    expect(second.delta.every((entry) => !deliveredIds.includes(entry.id))).toBe(true);
  });

  it('re-attests already-delivered root instructions as retained on later requests', () => {
    const file = transcript([userPrompt, assistantToolUse, toolResult]);
    const first = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
    });
    // First request carries the root as a delta root_user entry, so it is not
    // duplicated into retained.
    expect(first.retainedUserInstructions).toEqual([]);

    const deliveredIds = first.delta.map((entry) => entry.id);
    const second = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
      deliveredIds,
    });
    expect(second.delta).toEqual([]);
    // The root prompt is no longer in delta but stays authoritative via
    // retainedUserInstructions, which the kernel counts as root authority.
    expect(second.retainedUserInstructions).toEqual(['Clean the build directory.']);
  });

  it('keeps a new root instruction in delta and only retains older roots', () => {
    const secondUser = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Now run the tests.' }] },
    };
    const file = transcript([userPrompt, assistantToolUse, toolResult]);
    const first = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
    });
    appendLine(file, secondUser);
    const deliveredIds = first.delta.map((entry) => entry.id);
    const second = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
      deliveredIds,
    });
    expect(second.delta.some((entry) => entry.kind === 'user')).toBe(true);
    expect(second.retainedUserInstructions).toEqual(['Clean the build directory.']);
    // The new root is not duplicated into retained.
    expect(second.retainedUserInstructions).not.toContain('Now run the tests.');
  });

  it('re-sends the bounded window when no delivered set is known (state lost)', () => {
    const file = transcript([userPrompt, assistantToolUse]);
    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
      // deliveredIds omitted: readonly/missing state directory.
    });
    expect(request.delta.length).toBeGreaterThan(0);
    // The ids stay stable, so the server can de-duplicate the overlap.
    const again = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
    });
    expect(again.delta.map((entry) => entry.id)).toEqual(request.delta.map((entry) => entry.id));
  });
});

describe('guard transcript bounding', () => {
  it('keeps the first complete record when the file is exactly the byte budget', () => {
    const first = JSON.stringify({
      uuid: 'root-uuid',
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'ROOT_EXACT_MARKER' }] },
    });
    const head = `${first}\n`;
    const overhead = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '' }] },
    }).length;
    const padding = 128 * 1024 - Buffer.byteLength(head) - overhead;
    expect(padding).toBeGreaterThan(0);
    const filler = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'p'.repeat(padding) }] },
    });
    const file = rawTranscript(head + filler);

    const projected = readGuardTranscript(file);
    expect(
      projected?.entries.some(
        (entry) => entry.kind === 'user' && entry.text.includes('ROOT_EXACT_MARKER'),
      ),
    ).toBe(true);
  });

  it('caps the candidate window at the server delta maximum', () => {
    const lines = [];
    for (let index = 0; index < 80; index += 1) {
      lines.push({
        uuid: `u-${index}`,
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: `step ${index}` }] },
      });
    }
    const file = transcript(lines);
    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: {},
      transcriptPath: file,
    });
    expect(request.delta.length).toBeLessThanOrEqual(64);
    // The newest entries survive the cap.
    expect(request.delta.at(-1)).toMatchObject({ kind: 'assistant', text: 'step 79' });
  });
});

describe('guard conversation identity parity with the transcript parser', () => {
  it('uses the parent session id when the 128KiB tail is only a sidechain', () => {
    // A main record early in the file, then >128KiB of one agent's sidechain
    // records. The bounded tail alone would wrongly resolve to the agent id;
    // the authoritative whole-file rule must agree with the parser.
    const main = JSON.stringify({
      uuid: 'main-uuid',
      sessionId: 'parent-sess',
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'Main ask.' }] },
    });
    const sidechainLines: string[] = [];
    for (let index = 0; index < 24; index += 1) {
      sidechainLines.push(
        JSON.stringify({
          uuid: `side-uuid-${index}`,
          sessionId: 'parent-sess',
          agentId: 'agent-7',
          isSidechain: true,
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: `side step ${index} ` + 'x'.repeat(9_000) }],
          },
        }),
      );
    }
    const content = [main, ...sidechainLines].join('\n');
    expect(Buffer.byteLength(content)).toBeGreaterThan(128 * 1024);
    const file = rawTranscript(content, 'parent-sess.jsonl');

    const prepared = prepareGuardConversation({ source: 'claude', transcriptPath: file });
    const parsed = parseClaudeCodeJsonlTranscript({ text: content, filePath: file });

    expect(parsed.conversationId).toBe('claude-code:parent-sess');
    expect(prepared.conversationId).toBe(parsed.conversationId);
  });
});

describe('additional host conversation identity and transcript extraction', () => {
  it('maps new hook sources to the transcript parser namespace', () => {
    expect(resolveGuardConversationId({ source: 'codebuddy', sessionId: 's1' })).toBe(
      'codebuddy:s1',
    );
    expect(resolveGuardConversationId({ source: 'droid', sessionId: 's1' })).toBe('droid:s1');
    expect(resolveGuardConversationId({ source: 'qwen', sessionId: 's1' })).toBe('qwen:s1');
    expect(resolveGuardConversationId({ source: 'cursor', sessionId: 's1' })).toBe('cursor:s1');
    expect(resolveGuardConversationId({ source: 'cursor-agent', sessionId: 's1' })).toBe(
      'cursor:s1',
    );
    expect(resolveGuardConversationId({ source: 'qoder', sessionId: 's1' })).toBe('claude-code:s1');
    expect(resolveGuardConversationId({ source: 'antigravity', sessionId: 'conv-1' })).toBe(
      'antigravity:conv-1',
    );
    expect(resolveGuardConversationId({ source: 'copilot', sessionId: 's1' })).toBe('copilot:s1');
    expect(resolveGuardConversationId({ source: 'omp', sessionId: 'pi-1' })).toBe('pi:pi-1');
    expect(resolveGuardConversationId({ source: 'hermes', sessionId: 's1' })).toBe('hermes:s1');
    expect(resolveGuardConversationId({ source: 'kimi', sessionId: 's1' })).toBe('kimi:s1');
    expect(resolveGuardConversationId({ source: 'zcode', sessionId: 's1' })).toBe('generic:s1');
    expect(resolveGuardConversationId({ source: 'minimax', sessionId: 's1' })).toBe('minimax:s1');
    expect(resolveGuardConversationId({ source: 'trae', sessionId: 's1' })).toBe('trae:s1');
    expect(resolveGuardConversationId({ source: 'workbuddy', sessionId: 's1' })).toBe(
      'workbuddy:s1',
    );
  });

  it('projects Antigravity user and planner transcript records', () => {
    const file = transcript(
      [
        {
          source: 'USER_EXPLICIT',
          created_at: '2026-07-17T09:00:00Z',
          content:
            '<USER_REQUEST>Check the build.<ADDITIONAL_METADATA>{"cwd":"/work/api"}</ADDITIONAL_METADATA></USER_REQUEST>',
        },
        {
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: '2026-07-17T09:00:02Z',
          content: 'Running the build now.',
          tool_calls: [{ name: 'run_command', args: '{"CommandLine":"npm run build"}' }],
        },
      ],
      'transcript.jsonl',
    );
    const guard = readGuardTranscript(file);
    expect(guard?.entries.map(({ id: _id, ...entry }) => entry)).toEqual([
      { kind: 'user', source: 'root_user', text: 'Check the build.' },
      { kind: 'assistant', text: 'Running the build now.' },
      {
        kind: 'tool_call',
        name: 'run_command',
        arguments: { CommandLine: 'npm run build' },
      },
    ]);
    const prepared = prepareGuardConversation({
      source: 'antigravity',
      sessionId: 'conv-1',
      transcriptPath: file,
    });
    expect(prepared.conversationId).toBe('antigravity:conv-1');
    expect(prepared.transcript?.entries).toHaveLength(3);
  });

  it('projects Kimi wire records into guard delta entries', () => {
    const file = transcript(
      [
        {
          type: 'context.append_message',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Run it.' }],
            id: 'msg_1',
            origin: { kind: 'user' },
          },
        },
        {
          type: 'context.append_loop_event',
          event: {
            type: 'tool.call',
            uuid: 'call_u1',
            toolCallId: 'call_1',
            name: 'Bash',
            args: { command: 'ls' },
          },
        },
        {
          type: 'context.append_loop_event',
          event: {
            type: 'tool.result',
            parentUuid: 'call_u1',
            toolCallId: 'call_1',
            result: { output: [{ type: 'text', text: 'ok' }] },
          },
        },
        {
          type: 'context.append_loop_event',
          event: {
            type: 'content.part',
            uuid: 'part_u1',
            block: 0,
            part: { type: 'text', text: 'Done.' },
          },
        },
      ],
      'wire.jsonl',
    );
    const guard = readGuardTranscript(file);
    expect(guard?.entries).toEqual([
      {
        id: 'msg_1',
        kind: 'user',
        source: 'root_user',
        text: 'Run it.',
      },
      {
        id: 'call_u1:tool-call:0',
        kind: 'tool_call',
        callId: 'call_1',
        name: 'Bash',
        arguments: { command: 'ls' },
      },
      {
        id: 'call_u1:tool-result:0',
        kind: 'tool_output',
        callId: 'call_1',
        text: 'ok',
      },
      {
        id: 'part_u1:part:0',
        kind: 'assistant',
        text: 'Done.',
      },
    ]);
  });

  it('projects MiniMax canonical history envelopes into guard delta entries', () => {
    const file = transcript(
      [
        {
          message_id: 'msg-u',
          turn_id: 'turn-1',
          message: { role: 'user', content: 'hi', timestamp: 1_700_000_000_000 },
        },
        {
          message_id: 'msg-a',
          turn_id: 'turn-1',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'calling' },
              { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'ls' } },
            ],
            timestamp: 1_700_000_001_000,
          },
        },
        {
          message_id: 'msg-r',
          turn_id: 'turn-1',
          message: {
            role: 'toolResult',
            toolCallId: 'tc1',
            toolName: 'bash',
            content: [{ type: 'text', text: 'done' }],
            timestamp: 1_700_000_002_000,
          },
        },
      ],
      'messages.jsonl',
    );
    const guard = readGuardTranscript(file);
    expect(guard?.entries.map(({ id: _id, ...entry }) => entry)).toEqual([
      { kind: 'user', source: 'root_user', text: 'hi' },
      { kind: 'assistant', text: 'calling' },
      {
        kind: 'tool_call',
        callId: 'tc1',
        name: 'bash',
        arguments: { command: 'ls' },
      },
      { kind: 'tool_output', callId: 'tc1', name: 'bash', text: 'done' },
    ]);
    expect(guard?.entries.map((entry) => entry.id)).toEqual([
      'msg-u',
      'msg-a',
      'msg-a:tool-call:0',
      'msg-r:tool-result:0',
    ]);
  });

  it('projects WorkBuddy tree transcript lines on the active branch', () => {
    const userRow = {
      id: 'u1',
      type: 'message',
      role: 'user',
      parentId: '',
      sessionId: 'sess-w',
      content: [{ type: 'input_text', text: 'Fix the bug.' }],
    };
    const assistantRow = {
      id: 'a1',
      type: 'message',
      role: 'assistant',
      parentId: 'u1',
      sessionId: 'sess-w',
      content: [{ type: 'output_text', text: 'Checking.' }],
    };
    const callRow = {
      id: 'a1',
      type: 'function_call',
      parentId: 'a1',
      sessionId: 'sess-w',
      callId: 'call_1',
      name: 'Bash',
      arguments: '{"command":"pnpm test"}',
    };
    const resultRow = {
      id: 'r1',
      type: 'function_call_result',
      role: 'tool',
      parentId: 'a1',
      sessionId: 'sess-w',
      callId: 'call_1',
      output: [{ type: 'text', text: 'tests passed' }],
    };
    const abandoned = {
      id: 'old',
      type: 'message',
      role: 'assistant',
      parentId: 'u1',
      sessionId: 'sess-w',
      content: [{ type: 'output_text', text: 'Old branch.' }],
    };
    const finalRow = {
      id: 'a2',
      type: 'message',
      role: 'assistant',
      parentId: 'r1',
      sessionId: 'sess-w',
      content: [{ type: 'output_text', text: 'Fixed.' }],
    };
    const file = transcript(
      [userRow, assistantRow, callRow, resultRow, abandoned, finalRow],
      'sess-w.jsonl',
    );
    const guard = readGuardTranscript(file);
    expect(guard?.entries.map(({ id: _id, ...entry }) => entry)).toEqual([
      { kind: 'user', source: 'root_user', text: 'Fix the bug.' },
      { kind: 'assistant', text: 'Checking.' },
      {
        kind: 'tool_call',
        callId: 'call_1',
        name: 'Bash',
        arguments: { command: 'pnpm test' },
      },
      { kind: 'tool_output', callId: 'call_1', text: 'tests passed' },
      { kind: 'assistant', text: 'Fixed.' },
    ]);
    expect(JSON.stringify(guard?.entries)).not.toContain('Old branch.');
  });
});

describe('guard conversation parity with host transcript parsers', () => {
  it('aligns CodeBuddy guard identity with the codebuddy transcript projection', () => {
    const sessionId = '01a2a402-27e2-7115-b9c8-6852418e04b4';
    const content = [
      JSON.stringify({
        id: 'u1',
        type: 'message',
        role: 'user',
        sessionId,
        timestamp: 1798047936000,
        __codebuddyLocal: { sensitiveUserInputReviewed: true },
        content: [{ type: 'input_text', text: 'Run echo.' }],
      }),
      JSON.stringify({
        id: 'a1',
        parentId: 'u1',
        type: 'message',
        role: 'assistant',
        sessionId,
        timestamp: 1798047937000,
        content: [{ type: 'output_text', text: 'Running.' }],
      }),
      JSON.stringify({
        id: 'c1',
        parentId: 'a1',
        type: 'function_call',
        sessionId,
        timestamp: 1798047937100,
        name: 'Bash',
        callId: 'call_1',
        arguments: '{"command":"echo OK"}',
      }),
      JSON.stringify({
        id: 'r1',
        parentId: 'c1',
        type: 'function_call_result',
        sessionId,
        timestamp: 1798047937200,
        callId: 'call_1',
        output: [{ type: 'text', text: 'OK' }],
      }),
    ].join('\n');
    const filePath = transcriptAt(`.codebuddy/projects/-repo/${sessionId}.jsonl`, content);
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'codebuddy',
      sessionId,
      transcriptPath: filePath,
    });

    expect(parsed.source).toBe('codebuddy');
    expect(parsed.conversationId).toBe(`codebuddy:${sessionId}`);
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
    expect(prepared.transcript?.entries.map((entry) => entry.kind)).toEqual([
      'user',
      'assistant',
      'tool_call',
      'tool_output',
    ]);
  });

  it('aligns Droid guard identity and tool entries with the droid parser', () => {
    const sessionId = '41106a00-b5f5-4164-a94b-c8431674d5b1';
    const content = [
      JSON.stringify({ type: 'session_start', id: sessionId, cwd: '/work', version: 2 }),
      JSON.stringify({
        type: 'message',
        id: 'm1',
        timestamp: '2026-12-23T17:43:12.000Z',
        seq: 1,
        message: { role: 'user', content: [{ type: 'text', text: 'Run echo.' }] },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm2',
        parentId: 'm1',
        timestamp: '2026-12-23T17:43:13.000Z',
        seq: 2,
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'call_1', name: 'Execute', input: { command: 'echo OK' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'message',
        id: 'm3',
        parentId: 'm2',
        timestamp: '2026-12-23T17:43:14.000Z',
        seq: 3,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'OK' }],
        },
      }),
    ].join('\n');
    const filePath = transcriptAt(`.factory/sessions/-work/${sessionId}.jsonl`, content);
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'droid',
      sessionId,
      transcriptPath: filePath,
    });

    expect(parsed.source).toBe('droid');
    expect(prepared.conversationId).toBe(`droid:${sessionId}`);
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
    expect(prepared.transcript?.entries.map((entry) => entry.kind)).toEqual([
      'user',
      'tool_call',
      'tool_output',
    ]);
  });

  it('aligns Cursor guard identity with the cursor transcript projection', () => {
    const sessionId = '44f6fee3-e179-4940-a8bc-7948c61e71dc';
    const content = [
      JSON.stringify({
        role: 'user',
        message: { content: [{ type: 'text', text: 'Run echo.' }] },
      }),
      JSON.stringify({
        role: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Running.' },
            { type: 'tool_use', id: 'call_c1', name: 'Shell', input: { command: 'echo OK' } },
          ],
        },
      }),
    ].join('\n');
    const filePath = transcriptAt(
      `.grok/agent-host/projects/-ws/agent-transcripts/${sessionId}/${sessionId}.jsonl`,
      content,
    );
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'cursor',
      sessionId,
      transcriptPath: filePath,
    });

    expect(parsed.source).toBe('cursor');
    expect(prepared.conversationId).toBe(`cursor:${sessionId}`);
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
    expect(prepared.transcript?.entries.map((entry) => entry.kind)).toEqual([
      'user',
      'assistant',
      'tool_call',
    ]);
  });

  it('aligns Qwen guard identity with the qwen transcript projection', () => {
    const sessionId = '94088b9f-f280-4e29-8174-3d5184ebd31f';
    const content = [
      JSON.stringify({
        uuid: 'q1',
        parentUuid: null,
        sessionId,
        timestamp: '2026-12-23T17:43:52.213Z',
        type: 'user',
        provenance: 'real_user',
        message: { role: 'user', parts: [{ text: 'Run echo.' }] },
      }),
      JSON.stringify({
        uuid: 'q2',
        parentUuid: 'q1',
        sessionId,
        timestamp: '2026-12-23T17:43:53.728Z',
        type: 'assistant',
        provenance: 'assistant_output',
        message: {
          role: 'model',
          parts: [
            {
              functionCall: {
                id: 'call_q1',
                name: 'run_shell_command',
                args: { command: 'echo OK' },
              },
            },
          ],
        },
      }),
    ].join('\n');
    const filePath = transcriptAt(`.qwen/projects/-work/chats/${sessionId}.jsonl`, content);
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'qwen',
      sessionId,
      transcriptPath: filePath,
    });

    expect(parsed.source).toBe('qwen');
    expect(prepared.conversationId).toBe(`qwen:${sessionId}`);
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
    expect(prepared.transcript?.entries).toMatchObject([
      { id: 'q1', kind: 'user', source: 'root_user', text: 'Run echo.' },
      {
        id: 'q2:tool-call:0',
        kind: 'tool_call',
        name: 'run_shell_command',
        arguments: { command: 'echo OK' },
      },
    ]);
  });

  it('aligns Copilot guard identity with the events.jsonl parser', () => {
    const sessionId = '655593fc-710e-4222-8b47-2a04f597c803';
    const content = [
      JSON.stringify({
        type: 'session.start',
        data: { sessionId, context: { cwd: '/work' } },
        id: 'e0',
        timestamp: '2026-12-23T17:37:25.225Z',
        parentId: null,
      }),
      JSON.stringify({
        type: 'user.message',
        data: { content: 'Run echo.' },
        id: 'e1',
        timestamp: '2026-12-23T17:37:25.348Z',
        parentId: 'e0',
      }),
    ].join('\n');
    const filePath = transcriptAt(`.copilot/session-state/${sessionId}/events.jsonl`, content);
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'copilot',
      sessionId,
      transcriptPath: filePath,
    });

    expect(parsed.source).toBe('copilot');
    expect(prepared.conversationId).toBe(`copilot:${sessionId}`);
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
    expect(prepared.transcript?.entries).toMatchObject([
      { id: 'e1', kind: 'user', source: 'root_user', text: 'Run echo.' },
    ]);
  });

  it('aligns MiniMax compatible transcript identity with the minimax guard namespace', () => {
    const sessionId = 'mvs_e9db2e345972486cb74d2c58a55c25a7';
    const content = [
      JSON.stringify({
        uuid: 'm1',
        parentUuid: null,
        sessionId,
        timestamp: '2026-12-24T00:00:00.000Z',
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Run echo.' }] },
      }),
      JSON.stringify({
        uuid: 'm2',
        parentUuid: 'm1',
        sessionId,
        timestamp: '2026-12-24T00:00:01.000Z',
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: 'toolu_mm', name: 'bash', input: { command: 'x' } }],
        },
      }),
    ].join('\n');
    const filePath = transcriptAt(
      'minimax-plugin-hooks/transcripts/abc123.compatible.jsonl',
      content,
    );
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'minimax',
      sessionId,
      transcriptPath: filePath,
    });

    expect(parsed.source).toBe('minimax');
    expect(prepared.conversationId).toBe(`minimax:${sessionId}`);
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
  });

  it('keeps ZCode snapshot identity on the payload session instead of the temp filename', () => {
    const content = JSON.stringify({
      message: { role: 'user', content: [{ type: 'text', text: 'Run echo.' }] },
    });
    const filePath = transcriptAt('zcode-hook-abc/transcript.jsonl', content);
    const parsed = parseAgentTranscript({
      text: content,
      filePath,
      fallbackSessionId: 'sess_zcode_1',
    });
    const prepared = prepareGuardConversation({
      source: 'zcode',
      sessionId: 'sess_zcode_1',
      transcriptPath: filePath,
    });

    expect(parsed.conversationId).toBe('generic:sess_zcode_1');
    expect(prepared.conversationId).toBe('generic:sess_zcode_1');
    expect(prepared.traceId).toBe(parsed.traceId);
    expect(prepared.transcript?.entries.map((entry) => entry.kind)).toEqual(['user']);
  });

  it('still aligns ZCode Claude-shaped transcripts detected as claude-code with payload identity', () => {
    const content = [
      JSON.stringify({
        type: 'user',
        uuid: 'zcode-u1',
        timestamp: '2026-12-24T00:00:00.000Z',
        message: { role: 'user', content: 'Check this file.' },
      }),
    ].join('\n');
    const filePath = transcriptAt('zcode-transcript.jsonl', content);
    const parsed = parseAgentTranscript({
      text: content,
      filePath,
      fallbackSessionId: 'session_z',
    });
    const prepared = prepareGuardConversation({
      source: 'zcode',
      sessionId: 'session_z',
      transcriptPath: filePath,
    });

    expect(parsed.conversationId).toBe('claude-code:session_z');
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.traceId).toBe(parsed.traceId);
  });

  it('shares the Antigravity metadata stripping with the transcript parser', () => {
    const content = [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-23T18:56:50Z',
        content:
          '<USER_REQUEST>Check the build.</USER_REQUEST>\n<ADDITIONAL_METADATA>{"cwd":"/work"}</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>The user changed setting Model Selection.</USER_SETTINGS_CHANGE>',
      }),
    ].join('\n');
    const filePath = transcriptAt(
      'brain/conv-antigravity/.system_generated/logs/transcript.jsonl',
      content,
    );
    const parsed = parseAgentTranscript({ text: content, filePath });
    const prepared = prepareGuardConversation({
      source: 'antigravity',
      sessionId: 'conv-antigravity',
      transcriptPath: filePath,
    });
    const userEntry = prepared.transcript?.entries.find((entry) => entry.kind === 'user');

    expect(parsed.events[0]?.text).toBe('Check the build.');
    expect(userEntry).toMatchObject({ kind: 'user', text: 'Check the build.' });
    expect(prepared.conversationId).toBe(parsed.conversationId);
    expect(prepared.conversationId).toBe('antigravity:conv-antigravity');
  });
});
