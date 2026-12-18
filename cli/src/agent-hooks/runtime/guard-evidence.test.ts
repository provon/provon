import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
