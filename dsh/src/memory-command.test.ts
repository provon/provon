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

function memory(index: number, kind: MemoryRecord['kind'] = 'workflow'): MemoryRecord {
  return {
    id: `mmem_${index}`,
    projectId: 'p1',
    kind,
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

  it('rejects a statement that looks like a credential', () => {
    expect(
      parseRememberInput(
        'environment_fact Use ghp_abcdefghijklmnopqrstuvwxyz0123456789 for the deploy bot.',
      ),
    ).toEqual({ error: 'content must not contain secrets or credentials' });
  });

  it('rejects over-long statements', () => {
    const result = parseRememberInput(`workflow ${'x'.repeat(1001)}`);
    expect('error' in result).toBe(true);
  });
});

describe('memory command handlers', () => {
  it('refuses remember when memoryMode is off without calling the API', async () => {
    const rememberMemory = vi.fn();
    const runtime = runtimeStub({ config: { memoryMode: 'off' }, rememberMemory });
    const result = await runRememberCommand(runtime, 'workflow A valid statement here.');
    expect(result.kind).toBe('error');
    expect(result.text).toMatch(/memoryMode=off/);
    expect(rememberMemory).not.toHaveBeenCalled();
  });

  it('adds a shared memory and reports write-scope failures clearly', async () => {
    const rememberMemory = vi.fn(async () => memory(1));
    const runtime = runtimeStub({ rememberMemory });
    const ok = await runRememberCommand(runtime, 'workflow A valid statement here.');
    expect(ok.kind).toBe('success');
    expect(ok.text).toMatch(/project memory library/);
    expect(rememberMemory).toHaveBeenCalledWith({
      kind: 'workflow',
      content: 'A valid statement here.',
    });

    const denied = runtimeStub({
      rememberMemory: vi.fn(async () => {
        throw Object.assign(new Error('forbidden'), { status: 403 });
      }),
    });
    const error = await runRememberCommand(denied, 'workflow A valid statement here.');
    expect(error.kind).toBe('error');
    expect(error.text).toMatch(/lacks memory:write/);
  });

  it('lists numbered active memories', async () => {
    const runtime = runtimeStub({ listMemories: vi.fn(async () => [memory(1), memory(2)]) });
    const result = await runMemoryListCommand(runtime);
    expect(result.kind).toBe('success');
    expect(result.text).toContain('1. [workflow]');
    expect(result.text).toContain('2. [workflow]');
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
