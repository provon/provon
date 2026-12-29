import { describe, expect, it, vi } from 'vitest';
import {
  parseRememberInput,
  runMemoryForgetCommand,
  runMemoryListCommand,
  runRememberCommand,
} from './memory-command.js';
import type { ProvonRuntime } from './runtime.js';
import type { MemoryRecord } from '@provon/memory';

function runtimeStub(over: Record<string, unknown> = {}): ProvonRuntime {
  return {
    config: { memoryMode: 'inject' },
    rememberMemory: vi.fn(),
    listMemories: vi.fn(),
    forgetMemory: vi.fn(),
    ...over,
  } as unknown as ProvonRuntime;
}

function memory(index: number): MemoryRecord {
  return {
    id: `mmem_${index}`,
    projectId: 'p1',
    status: 'active',
    content: `Workflow statement number ${index} with enough padding.`,
    topics: [],
    fingerprint: `fp-${index}`,
    citations: [],
    createdAt: 1,
    updatedAt: 1,
  };
}

describe('parseRememberInput', () => {
  it('treats the whole input as the statement', () => {
    expect(parseRememberInput('  I prefer concise answers  ')).toEqual({
      content: 'I prefer concise answers',
    });
    expect(parseRememberInput('Always run pnpm test before pushing.')).toEqual({
      content: 'Always run pnpm test before pushing.',
    });
  });

  it('rejects empty or too-short statements with usage guidance', () => {
    expect(parseRememberInput('')).toHaveProperty('error');
    expect(parseRememberInput('   ')).toHaveProperty('error');
    expect(parseRememberInput('short')).toHaveProperty('error');
  });

  it('rejects a statement that looks like a credential', () => {
    expect(
      parseRememberInput('Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for the deploy bot.'),
    ).toEqual({ error: 'content must not contain secrets or credentials' });
  });

  it('rejects over-long statements', () => {
    const result = parseRememberInput('x'.repeat(1001));
    expect('error' in result).toBe(true);
  });
});

describe('memory command handlers', () => {
  it('refuses remember when memoryMode is off without calling the API', async () => {
    const rememberMemory = vi.fn();
    const runtime = runtimeStub({ config: { memoryMode: 'off' }, rememberMemory });
    const result = await runRememberCommand(runtime, 'A valid statement here.');
    expect(result.kind).toBe('error');
    expect(result.text).toMatch(/memoryMode=off/);
    expect(rememberMemory).not.toHaveBeenCalled();
  });

  it('adds a shared memory and reports write-scope failures clearly', async () => {
    const rememberMemory = vi.fn(async () => memory(1));
    const runtime = runtimeStub({ rememberMemory });
    const ok = await runRememberCommand(runtime, 'A valid statement here.');
    expect(ok.kind).toBe('success');
    expect(ok.text).toMatch(/project memory library/);
    expect(rememberMemory).toHaveBeenCalledWith({
      content: 'A valid statement here.',
    });

    const denied = runtimeStub({
      rememberMemory: vi.fn(async () => {
        throw Object.assign(new Error('forbidden'), { status: 403 });
      }),
    });
    const error = await runRememberCommand(denied, 'A valid statement here.');
    expect(error.kind).toBe('error');
    expect(error.text).toMatch(/lacks memory:write/);
  });

  it('lists numbered active memories', async () => {
    const runtime = runtimeStub({ listMemories: vi.fn(async () => [memory(1), memory(2)]) });
    const result = await runMemoryListCommand(runtime);
    expect(result.kind).toBe('success');
    expect(result.text).toContain('1. Workflow statement number 1');
    expect(result.text).toContain('2. Workflow statement number 2');
    expect(result.text).toMatch(/forget <number>/);
  });

  it('forget validates the selector and deletes the chosen memory for everyone', async () => {
    const listMemories = vi.fn(async () => [memory(1), memory(2)]);
    const forgetMemory = vi.fn(async () => undefined);
    const runtime = runtimeStub({ listMemories, forgetMemory });

    const bad = await runMemoryForgetCommand(runtime, '0');
    expect(bad.kind).toBe('error');
    expect(forgetMemory).not.toHaveBeenCalled();

    const ok = await runMemoryForgetCommand(runtime, '2');
    expect(ok.kind).toBe('success');
    expect(ok.text).toMatch(/removed for everyone/);
    expect(forgetMemory).toHaveBeenCalledWith('mmem_2');
  });

  it('maps a delete 403 to a clear error', async () => {
    const runtime = runtimeStub({
      listMemories: vi.fn(async () => [memory(1)]),
      forgetMemory: vi.fn(async () => {
        throw Object.assign(new Error('forbidden'), { status: 403 });
      }),
    });
    const result = await runMemoryForgetCommand(runtime, '1');
    expect(result.kind).toBe('error');
    expect(result.text).toMatch(/lacks memory:write/);
  });
});
