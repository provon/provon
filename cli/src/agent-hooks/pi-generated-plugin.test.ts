import fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPiHooks } from './pi.js';

const spawnMock = vi.hoisted(() =>
  vi.fn(() => ({
    on: vi.fn(),
    unref: vi.fn(),
    stdin: { on: vi.fn(), end: vi.fn() },
  })),
);

vi.mock('node:child_process', () => ({ spawn: spawnMock }));

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  spawnMock.mockClear();
});

describe('generated Pi trace extension', () => {
  it('runs every handler with a context lacking getSessionFile without ReferenceError', async () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'provon-pi-plugin-'));
    dirs.push(projectDir);
    const trace = installPiHooks(
      { projectDir, projectId: 'p', apiKey: 'k', apiUrl: 'https://api.example.test' },
      'trace',
    );
    const harnessPath = path.join(projectDir, 'pi-trace-harness.mjs');
    fs.writeFileSync(harnessPath, fs.readFileSync(trace.extensionPath, 'utf8'));

    const mod = (await import(pathToFileURL(harnessPath).href)) as {
      default: (pi: { on: (event: string, handler: (...args: unknown[]) => void) => void }) => void;
    };
    const handlers = new Map<string, (...args: unknown[]) => void>();
    mod.default({ on: (event, handler) => handlers.set(event, handler) });

    const ctx = { cwd: projectDir, sessionManager: { getSessionId: () => 'sid' } };
    for (const event of [
      'tool_result',
      'tool_execution_end',
      'turn_end',
      'agent_settled',
      'session_shutdown',
    ]) {
      expect(() => handlers.get(event)!({ id: event }, ctx)).not.toThrow();
    }
    expect(spawnMock).toHaveBeenCalledTimes(5);
  });
});
