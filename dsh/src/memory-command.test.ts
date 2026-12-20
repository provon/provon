import { describe, expect, it, vi } from 'vitest';
import {
  parseRememberInput,
  runMemoryForgetCommand,
  runMemoryListCommand,
  runRememberCommand,
} from './memory-command.js';
import type { ProvonRuntime } from './runtime.js';
import type { MemoryDocumentEntry } from '@provon/memory';

function runtimeStub(over: Record<string, unknown> = {}): ProvonRuntime {
  return {
    config: { memoryMode: 'inject' },
    rememberMemory: vi.fn(),
    listMemories: vi.fn(),
    forgetMemory: vi.fn(),
    ...over,
  } as unknown as ProvonRuntime;
}

function entry(index: number, kind = 'workflow'): MemoryDocumentEntry {
  return {
    id: `mmem${index}`,
    fingerprint: `fp-${index}`,
    kind: kind as MemoryDocumentEntry['kind'],
    content: `Workflow statement number ${index} with enough padding.`,
    topics: [],
    confidence: null,
    updatedAt: null,
    source: null,
  };
}

describe('parseRememberInput', () => {
  it('parses an explicit kind prefix', () => {
    expect(parseRememberInput('user_preference I prefer concise answers')).toEqual({
      kind: 'user_preference',
      content: 'I prefer concise answers',
    });
  });

  it('defaults to project_convention when the first token is not a kind', () => {
    expect(parseRememberInput('Always run pnpm test before pushing.')).toEqual({
      kind: 'project_convention',
      content: 'Always run pnpm test before pushing.',
    });
  });

  it('accepts case/kebab/label kind tokens', () => {
    expect(parseRememberInput('Workflow Use the release branch flow.')).toMatchObject({
      kind: 'workflow',
      content: 'Use the release branch flow.',
    });
    expect(parseRememberInput('PROJECT-CONVENTION Run typecheck first.')).toMatchObject({
      kind: 'project_convention',
    });
  });

  it('treats a kind-like word inside the sentence correctly', () => {
    // A known kind only counts as the prefix when it is the first token and a
    // statement follows.
    const parsed = parseRememberInput('workflow');
    expect('error' in parsed).toBe(true);
  });

  it('rejects empty or too-short statements with usage guidance', () => {
    expect(parseRememberInput('')).toHaveProperty('error');
    expect(parseRememberInput('user_preference ')).toHaveProperty('error');
    expect(parseRememberInput('short')).toHaveProperty('error');
  });

  it('rejects over-long statements', () => {
    const result = parseRememberInput(`workflow ${'x'.repeat(1001)}`);
    expect('error' in result).toBe(true);
  });
});

describe('memory command handlers', () => {
  it('refuses remember when memoryMode is off without writing', async () => {
    const rememberMemory = vi.fn();
    const runtime = runtimeStub({ config: { memoryMode: 'off' }, rememberMemory });
    const result = await runRememberCommand(runtime, 's', 'workflow A valid statement here.');
    expect(result.kind).toBe('error');
    expect(result.text).toMatch(/memoryMode=off/);
    expect(rememberMemory).not.toHaveBeenCalled();
  });

  it('reports 401 separately from missing write scope', async () => {
    const runtime = runtimeStub({
      rememberMemory: vi.fn(async () => ({
        path: '/ws/MEMORY.md',
        duplicate: false,
        fingerprint: 'f',
        entry: null,
        sync: {
          synced: true,
          pulled: 0,
          pushed: 0,
          pushForbidden: false,
          unauthorized: true,
          remoteReachable: true,
          skippedInvalid: 0,
        },
      })),
    });
    const result = await runRememberCommand(runtime, 's', 'workflow A valid statement here.');
    expect(result.text).toMatch(/API key was rejected/);
  });

  it('lists numbered memories', async () => {
    const runtime = runtimeStub({
      listMemories: vi.fn(async () => ({
        filePath: '/ws/MEMORY.md',
        entries: [entry(1), entry(2)],
      })),
    });
    const result = await runMemoryListCommand(runtime, 's');
    expect(result.kind).toBe('success');
    expect(result.text).toContain('1. [workflow]');
    expect(result.text).toContain('2. [workflow]');
    expect(result.text).toMatch(/forget <number>/);
  });

  it('forget validates the selector and maps the number to a fingerprint', async () => {
    const listMemories = vi.fn(async () => ({
      filePath: '/ws/MEMORY.md',
      entries: [entry(1), entry(2)],
    }));
    const forgetMemory = vi.fn(async () => ({
      removed: true,
      fingerprint: 'fp-2',
      path: '/ws/MEMORY.md',
      sync: null,
    }));
    const runtime = runtimeStub({ listMemories, forgetMemory });

    const bad = await runMemoryForgetCommand(runtime, 's', '0');
    expect(bad.kind).toBe('error');
    expect(forgetMemory).not.toHaveBeenCalled();

    const ok = await runMemoryForgetCommand(runtime, 's', '2');
    expect(ok.kind).toBe('success');
    expect(forgetMemory).toHaveBeenCalledWith('s', 'fp-2', { global: false });
  });

  it('passes --global through and confirms the project deletion', async () => {
    const listMemories = vi.fn(async () => ({ filePath: '/ws/MEMORY.md', entries: [entry(1)] }));
    const forgetMemory = vi.fn(async () => ({
      removed: true,
      fingerprint: 'fp-1',
      path: '/ws/MEMORY.md',
      sync: null,
      globalDelete: { attempted: true, resolved: true },
    }));
    const runtime = runtimeStub({ listMemories, forgetMemory });

    const result = await runMemoryForgetCommand(runtime, 's', '1 --global');
    expect(result.kind).toBe('success');
    expect(result.text).toMatch(/Globally deleted/);
    expect(forgetMemory).toHaveBeenCalledWith('s', 'fp-1', { global: true });
  });

  it('maps a global-delete 403 to a clear error without claiming local removal', async () => {
    const listMemories = vi.fn(async () => ({ filePath: '/ws/MEMORY.md', entries: [entry(1)] }));
    const forgetMemory = vi.fn(async () => {
      throw Object.assign(new Error('forbidden'), { status: 403 });
    });
    const runtime = runtimeStub({ listMemories, forgetMemory });

    const result = await runMemoryForgetCommand(runtime, 's', '1 --global');
    expect(result.kind).toBe('error');
    expect(result.text).toMatch(/lacks memory:write/);
    expect(result.text).toMatch(/not changed/);
  });

  it('refuses a remember whose fingerprint is globally tombstoned', async () => {
    const runtime = runtimeStub({
      rememberMemory: vi.fn(async () => ({
        path: '/ws/MEMORY.md',
        duplicate: false,
        fingerprint: 'fp-1',
        entry: null,
        blockedByTombstone: true,
        sync: {
          synced: true,
          pulled: 0,
          pushed: 0,
          pushForbidden: false,
          unauthorized: false,
          remoteReachable: true,
          skippedInvalid: 0,
          tombstoned: ['fp-1'],
        },
      })),
    });
    const result = await runRememberCommand(
      runtime,
      's',
      'workflow A statement that was globally deleted.',
    );
    expect(result.kind).toBe('error');
    expect(result.text).toMatch(/globally deleted/);
  });
});
