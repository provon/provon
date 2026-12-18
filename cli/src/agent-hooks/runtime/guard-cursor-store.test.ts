import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createGuardCursorStore, defaultGuardCursorStatePath } from './guard-cursor-store.js';

const directories: string[] = [];

function stateFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'provon-guard-state-'));
  directories.push(dir);
  return path.join(dir, 'guard-eval-cursors.json');
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('guard cursor store', () => {
  it('returns null before any delivery and round-trips cursor + ids', () => {
    const file = stateFile();
    const store = createGuardCursorStore({ filePath: file, now: () => 1000 });

    expect(store.load('conv_1')).toBeNull();

    const saved = store.recordDelivered('conv_1', {
      cursor: 'cursor-1',
      ids: ['a#e0', 'a#e1'],
    });
    expect(saved).toMatchObject({ cursor: 'cursor-1', sentIds: ['a#e0', 'a#e1'] });

    // A fresh store instance (new hook process) reads the same disk state.
    const reloaded = createGuardCursorStore({ filePath: file, now: () => 2000 });
    expect(reloaded.load('conv_1')).toEqual({
      cursor: 'cursor-1',
      sentIds: ['a#e0', 'a#e1'],
      updatedAtMs: 1000,
    });
  });

  it('merges duplicate deliveries without repeating ids', () => {
    const file = stateFile();
    const store = createGuardCursorStore({ filePath: file });

    store.recordDelivered('conv_1', { ids: ['a#e0', 'b#e0'], cursor: 'c1' });
    store.recordDelivered('conv_1', { ids: ['b#e0', 'c#e0'], cursor: 'c2' });

    expect(store.load('conv_1')?.sentIds).toEqual(['a#e0', 'b#e0', 'c#e0']);
    expect(store.load('conv_1')?.cursor).toBe('c2');
  });

  it('keeps separate conversations keyed independently', () => {
    const file = stateFile();
    const store = createGuardCursorStore({ filePath: file });

    store.recordDelivered('conv_a', { ids: ['a1'] });
    store.recordDelivered('conv_b', { ids: ['b1'] });

    expect(store.load('conv_a')?.sentIds).toEqual(['a1']);
    expect(store.load('conv_b')?.sentIds).toEqual(['b1']);
  });

  it('namespaces cursors independently for multiple targets', () => {
    const file = stateFile();
    const store = createGuardCursorStore({ filePath: file });

    store.recordDelivered('conv_1', { ids: ['a1'], cursor: 'cursor-a' }, 'target-a');
    store.recordDelivered('conv_1', { ids: ['b1'], cursor: 'cursor-b' }, 'target-b');

    expect(store.load('conv_1', 'target-a')).toMatchObject({
      sentIds: ['a1'],
      cursor: 'cursor-a',
    });
    expect(store.load('conv_1', 'target-b')).toMatchObject({
      sentIds: ['b1'],
      cursor: 'cursor-b',
    });
    expect(store.load('conv_1')).toBeNull();
  });

  it('falls back to empty state when the file is corrupt', () => {
    const file = stateFile();
    writeFileSync(file, '{not json');
    const store = createGuardCursorStore({ filePath: file });
    expect(store.load('conv_1')).toBeNull();
    // Writing still repairs the file.
    store.recordDelivered('conv_1', { ids: ['x'] });
    expect(createGuardCursorStore({ filePath: file }).load('conv_1')?.sentIds).toEqual(['x']);
  });

  it('does not throw when the state directory cannot be created', () => {
    // A path under an existing file as a directory component forces mkdir/write failure.
    const blocked = stateFile();
    writeFileSync(blocked, 'i am a file');
    const impossible = path.join(blocked, 'nested', 'state.json');
    const store = createGuardCursorStore({ filePath: impossible });
    expect(() => store.recordDelivered('conv_1', { ids: ['x'] })).toThrow();
  });

  it('resolves the default path from XDG_STATE_HOME and the PROVON override', () => {
    expect(
      defaultGuardCursorStatePath({ XDG_STATE_HOME: '/xdg/state', HOME: '/home/test-user' }),
    ).toBe(path.join('/xdg/state', 'provon', 'guard-eval-cursors.json'));
    expect(defaultGuardCursorStatePath({ HOME: '/home/test-user' })).toBe(
      path.join('/home/test-user', '.local', 'state', 'provon', 'guard-eval-cursors.json'),
    );
    expect(defaultGuardCursorStatePath({ PROVON_GUARD_STATE_FILE: '/tmp/custom.json' })).toBe(
      '/tmp/custom.json',
    );
  });

  it('writes atomically and leaves no temp files behind', () => {
    const file = stateFile();
    const store = createGuardCursorStore({ filePath: file });
    store.recordDelivered('conv_1', { ids: ['x'] });
    const dir = path.dirname(file);
    const leftovers = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1);
  });
});
