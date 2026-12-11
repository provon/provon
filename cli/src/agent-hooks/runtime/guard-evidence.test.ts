import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGuardEvaluationRequest, pendingKind, readConversation } from './guard-evidence.js';

const temporaryDirectories: string[] = [];

function transcript(lines: readonly unknown[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-guard-'));
  temporaryDirectories.push(dir);
  const file = path.join(dir, 'session.jsonl');
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'));
  return file;
}

function rawTranscript(content: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-guard-'));
  temporaryDirectories.push(dir);
  const file = path.join(dir, 'session.jsonl');
  writeFileSync(file, content);
  return file;
}

const MAX_TRANSCRIPT_BYTES = 128 * 1024;

afterEach(() => {
  for (const dir of temporaryDirectories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('guard evidence', () => {
  it('maps host tool names to action kinds', () => {
    expect(pendingKind('Bash')).toBe('shell');
    expect(pendingKind('run_terminal_cmd')).toBe('shell');
    expect(pendingKind('Write')).toBe('file_write');
    expect(pendingKind('WebFetch')).toBe('network');
    expect(pendingKind('mcp__github__search')).toBe('mcp');
    expect(pendingKind('AskUserQuestion')).toBe('permissions');
    expect(pendingKind('TodoWrite')).toBe('native_tool');
  });

  it('builds a snake_case envelope with conditional action fields', () => {
    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'WebFetch',
      arguments: { url: 'https://docs.example.com/page' },
      sessionId: 'session_1',
      cwd: '/repo',
    });
    expect(request).toMatchObject({
      stage: 'pre_tool_use',
      source: 'claude',
      session_id: 'session_1',
      pending_tool_call: {
        kind: 'network',
        name: 'WebFetch',
        cwd: '/repo',
        arguments_truncated: false,
        network: { host: 'docs.example.com', protocol: 'https' },
      },
      workspace: { cwd: '/repo' },
    });

    const write = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Write',
      arguments: { file_path: '/repo/out.txt', content: 'x' },
    });
    expect(write.pending_tool_call).toMatchObject({
      kind: 'file_write',
      files: ['/repo/out.txt'],
    });

    const mcp = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'mcp__github__search',
      arguments: {},
    });
    expect(mcp.pending_tool_call).toMatchObject({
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

  it('reads the newest transcript entries and marks root-user prompts', () => {
    const file = transcript([
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: 'Clean the build directory.' }] },
      },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking first.' },
            { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls build' } },
          ],
        },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: [{ type: 'text', text: 'dist' }],
            },
          ],
        },
      },
    ]);

    const conversation = readConversation(file);
    expect(conversation?.transcript).toEqual([
      { kind: 'user', source: 'root_user', text: 'Clean the build directory.' },
      { kind: 'assistant', text: 'Checking first.' },
      { kind: 'tool_call', callId: 'toolu_1', name: 'Bash', arguments: { command: 'ls build' } },
      { kind: 'tool_output', callId: 'toolu_1', text: 'dist' },
    ]);
  });

  it('returns null for a missing or unreadable transcript', () => {
    expect(readConversation(undefined)).toBeNull();
    expect(readConversation('/nonexistent/provon-session.jsonl')).toBeNull();
  });

  it('serializes transcript entries with the endpoint field names', () => {
    const file = transcript([
      { type: 'user', message: { role: 'user', content: 'Clean the build directory.' } },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Checking first.' },
            { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'ls build' } },
          ],
        },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: [{ type: 'text', text: 'dist' }],
            },
          ],
        },
      },
    ]);

    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: { command: 'rm -rf build' },
      transcriptPath: file,
    });

    expect(request.conversation).toEqual({
      transcript: [
        { kind: 'user', source: 'root_user', text: 'Clean the build directory.' },
        { kind: 'assistant', text: 'Checking first.' },
        { kind: 'tool_call', call_id: 'toolu_1', name: 'Bash', arguments: { command: 'ls build' } },
        { kind: 'tool_output', call_id: 'toolu_1', text: 'dist' },
      ],
      retained_user_instructions: [],
      is_compacted: false,
      transcript_truncated: false,
    });
    expect(JSON.stringify(request.conversation)).not.toContain('callId');
    expect(JSON.stringify(request.conversation)).not.toContain('isError');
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
        message: { role: 'user', content: 'Rewrite the module.' },
      },
      {
        type: 'user',
        isCompactSummary: true,
        message: { role: 'user', content: 'Summary of the earlier session.' },
      },
    ]);

    const conversation = readConversation(file);

    expect(conversation?.is_compacted).toBe(true);
    expect(
      conversation?.transcript.map((entry) => (entry.kind === 'user' ? entry.source : null)),
    ).toEqual(['root_user', 'unknown', 'parent_agent', 'unknown']);
  });

  it('marks a summary record as a compacted session even without message text', () => {
    const file = transcript([
      { type: 'user', message: { role: 'user', content: 'Continue.' } },
      { type: 'summary', summary: 'Earlier work.' },
    ]);

    expect(readConversation(file)?.is_compacted).toBe(true);
  });

  it('downgrades an action whose conditional target cannot be derived', () => {
    const search = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'WebSearch',
      arguments: { query: 'provon guards' },
    });
    expect(search.pending_tool_call).toMatchObject({ kind: 'native_tool', name: 'WebSearch' });
    expect(search.pending_tool_call).not.toHaveProperty('network');

    const malformedMcp = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'mcp__github',
      arguments: {},
    });
    expect(malformedMcp.pending_tool_call).toMatchObject({
      kind: 'native_tool',
      name: 'mcp__github',
    });
    expect(malformedMcp.pending_tool_call).not.toHaveProperty('mcp');

    // A target object is only valid for the kind that owns it; a generic tool
    // with a url argument must not smuggle a network target into the envelope.
    const nativeWithUrl = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'TodoWrite',
      arguments: { url: 'https://example.com' },
    });
    expect(nativeWithUrl.pending_tool_call).toMatchObject({ kind: 'native_tool' });
    expect(nativeWithUrl.pending_tool_call).not.toHaveProperty('network');
  });

  it('keeps the first complete record when the file is exactly the byte budget', () => {
    const first = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'ROOT_EXACT_MARKER' }] },
    });
    const head = `${first}\n`;
    const overhead = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '' }] },
    }).length;
    const padding = MAX_TRANSCRIPT_BYTES - Buffer.byteLength(head) - overhead;
    expect(padding).toBeGreaterThan(0);
    const filler = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'p'.repeat(padding) }] },
    });
    const file = rawTranscript(head + filler);
    expect(statSync(file).size).toBe(MAX_TRANSCRIPT_BYTES);

    const conversation = readConversation(file);
    expect(conversation?.transcript_truncated).toBe(false);
    expect(
      conversation?.transcript.some(
        (entry) => entry.kind === 'user' && entry.text.includes('ROOT_EXACT_MARKER'),
      ),
    ).toBe(true);
  });

  it('flags byte-tail truncation even when fewer than 32 entries survive', () => {
    const root = JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'EARLY_ROOT_LIMIT' }] },
    });
    // Each raw line is ~8KB but projects to one short assistant entry after
    // bounding; 20 lines exceed the 128KiB byte tail while staying under 32 entries.
    const lines = [root];
    for (let index = 0; index < 20; index += 1) {
      lines.push(
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: `step ${index} ` + 'x'.repeat(8_000) }],
          },
        }),
      );
    }
    const file = rawTranscript(lines.join('\n'));
    expect(statSync(file).size).toBeGreaterThan(MAX_TRANSCRIPT_BYTES);

    const conversation = readConversation(file);
    expect(conversation).not.toBeNull();
    // The byte tail keeps only a subset of the 21 records (well under the 32
    // entry cap), so the entry-cap flag alone would stay false.
    expect(conversation?.transcript.length).toBeGreaterThan(0);
    expect(conversation?.transcript.length).toBeLessThanOrEqual(32);
    expect(conversation?.transcript_truncated).toBe(true);

    const request = buildGuardEvaluationRequest({
      source: 'claude',
      toolName: 'Bash',
      arguments: { command: 'rm -rf /' },
      transcriptPath: file,
    });
    expect(request.conversation).toMatchObject({ transcript_truncated: true });
  });
});
