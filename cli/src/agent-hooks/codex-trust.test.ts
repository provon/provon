import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, describe, expect, it } from 'vitest';
import { installCodexHooks, uninstallCodexHooks } from './codex.js';
import { commandHookHash, syncCodexTrustState } from './codex-trust.js';
import type { HookEntry } from './merge.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-codex-trust-'));
  dirs.push(dir);
  return dir;
}

const GUARD_COMMAND = 'provon hook invoke codex preToolUse';
const TRACE_COMMAND = 'provon hook invoke codex postToolUse';

function fixtureHooks(): Record<string, HookEntry[]> {
  return {
    PreToolUse: [
      { matcher: '.*', hooks: [{ type: 'command', command: GUARD_COMMAND, timeout: 10 }] },
    ],
    PostToolUse: [
      { matcher: '.*', hooks: [{ type: 'command', command: TRACE_COMMAND, timeout: 30 }] },
    ],
  };
}

function trustKey(hooksJsonPath: string, snakeEvent: string): string {
  return `${path.resolve(hooksJsonPath)}:${snakeEvent}:0:0`;
}

function readState(text: string): Record<string, unknown> | undefined {
  const parsed = parseToml(text) as unknown as {
    hooks?: { state?: Record<string, unknown> };
  };
  return parsed.hooks?.state;
}

function stateEntry(text: string, key: string): unknown {
  return readState(text)?.[key];
}

describe('Codex hook trust state', () => {
  it('writes nested HookStateToml tables and preserves unrelated config and foreign entries', () => {
    const dir = tempDir();
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    fs.writeFileSync(
      configPath,
      [
        'model = "deepseek"',
        'model_provider = "local"',
        '',
        '[model_providers.local]',
        'name = "local"',
        'base_url = "http://127.0.0.1:18322/v1"',
        '',
        '[hooks.state."/other/tool/hooks.json:stop:0:0"]',
        'trusted_hash = "sha256:foreign"',
        'trusted_content_hash = "sha256:foreign-content"',
        '',
      ].join('\n'),
      'utf8',
    );

    syncCodexTrustState(hooksPath, fixtureHooks());

    const text = fs.readFileSync(configPath, 'utf8');
    const preKey = trustKey(hooksPath, 'pre_tool_use');
    const postKey = trustKey(hooksPath, 'post_tool_use');
    expect(text).toContain(`[hooks.state."${preKey}"]`);
    expect(text).toContain(`[hooks.state."${postKey}"]`);
    expect(text).not.toMatch(/^\[hooks\.state\]$/m);
    expect(text).toContain('base_url = "http://127.0.0.1:18322/v1"');
    expect(stateEntry(text, preKey)).toEqual({
      trusted_hash: commandHookHash({
        snakeEvent: 'pre_tool_use',
        matcher: '.*',
        command: GUARD_COMMAND,
        timeoutSec: 10,
      }),
    });
    expect(stateEntry(text, postKey)).toEqual({
      trusted_hash: commandHookHash({
        snakeEvent: 'post_tool_use',
        matcher: '.*',
        command: TRACE_COMMAND,
        timeoutSec: 30,
      }),
    });
    expect(stateEntry(text, '/other/tool/hooks.json:stop:0:0')).toEqual({
      trusted_hash: 'sha256:foreign',
      trusted_content_hash: 'sha256:foreign-content',
    });

    syncCodexTrustState(hooksPath, fixtureHooks());
    expect(fs.readFileSync(configPath, 'utf8')).toBe(text);
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
  });

  it('replaces managed tables in CRLF config files without duplicating them', () => {
    const dir = tempDir();
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    const preKey = trustKey(hooksPath, 'pre_tool_use');
    fs.writeFileSync(
      configPath,
      ['model = "keep"', '', `[hooks.state."${preKey}"]`, 'trusted_hash = "sha256:stale"', ''].join(
        '\r\n',
      ),
      'utf8',
    );

    syncCodexTrustState(hooksPath, fixtureHooks());

    const text = fs.readFileSync(configPath, 'utf8');
    expect(text).toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect(text.split(`[hooks.state."${preKey}"]`).length - 1).toBe(1);
    expect(stateEntry(text, preKey)).toEqual({
      trusted_hash: commandHookHash({
        snakeEvent: 'pre_tool_use',
        matcher: '.*',
        command: GUARD_COMMAND,
        timeoutSec: 10,
      }),
    });
    syncCodexTrustState(hooksPath, fixtureHooks());
    expect(fs.readFileSync(configPath, 'utf8')).toBe(text);
  });

  it('updates managed hashes and removes stale Provon entries', () => {
    const dir = tempDir();
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    const preKey = trustKey(hooksPath, 'pre_tool_use');
    const staleKey = trustKey(hooksPath, 'stop');
    const foreignKey = '/other/hooks.json:pre_tool_use:0:0';
    fs.writeFileSync(
      configPath,
      [
        'model = "keep"',
        '',
        `[hooks.state."${preKey}"]`,
        'trusted_hash = "sha256:stale"',
        'trusted_content_hash = "sha256:old-extra"',
        '',
        `[hooks.state."${staleKey}"]`,
        'trusted_hash = "sha256:stale-stop"',
        '',
        `[hooks.state."${foreignKey}"]`,
        'trusted_hash = "sha256:foreign"',
        '',
      ].join('\n'),
      'utf8',
    );

    syncCodexTrustState(hooksPath, {
      PreToolUse: [
        { matcher: '.*', hooks: [{ type: 'command', command: GUARD_COMMAND, timeout: 10 }] },
      ],
    });

    const text = fs.readFileSync(configPath, 'utf8');
    expect(stateEntry(text, preKey)).toEqual({
      trusted_hash: commandHookHash({
        snakeEvent: 'pre_tool_use',
        matcher: '.*',
        command: GUARD_COMMAND,
        timeoutSec: 10,
      }),
    });
    expect(stateEntry(text, staleKey)).toBeUndefined();
    expect(stateEntry(text, foreignKey)).toEqual({ trusted_hash: 'sha256:foreign' });
    expect(text).not.toContain('trusted_content_hash');
    expect(text).toContain('model = "keep"');
  });

  it('removes all Provon entries while keeping foreign ones', () => {
    const dir = tempDir();
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    const preKey = trustKey(hooksPath, 'pre_tool_use');
    const foreignKey = '/other/hooks.json:stop:0:0';
    fs.writeFileSync(
      configPath,
      [
        'model = "keep"',
        '',
        `[hooks.state."${preKey}"]`,
        'trusted_hash = "sha256:stale"',
        '',
        `[hooks.state."${foreignKey}"]`,
        'trusted_hash = "sha256:foreign"',
        '',
      ].join('\n'),
      'utf8',
    );

    syncCodexTrustState(hooksPath, {});

    const text = fs.readFileSync(configPath, 'utf8');
    expect(text).not.toContain(preKey);
    expect(stateEntry(text, foreignKey)).toEqual({ trusted_hash: 'sha256:foreign' });
    expect(readState(text)).toEqual({
      [foreignKey]: { trusted_hash: 'sha256:foreign' },
    });
  });

  it('removes hooks.state entirely when no entries remain and round-trips the original config', () => {
    const dir = tempDir();
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    const original = 'model = "keep"\n\n[model_providers.local]\nname = "local"\n';
    fs.writeFileSync(configPath, original, 'utf8');

    syncCodexTrustState(hooksPath, fixtureHooks());
    expect(fs.readFileSync(configPath, 'utf8')).not.toBe(original);

    syncCodexTrustState(hooksPath, {});
    const restored = fs.readFileSync(configPath, 'utf8');
    expect(restored).toBe(original);
    expect(restored).not.toContain('hooks.state');
  });

  it('migrates legacy flat Provon entries to nested tables and keeps foreign flat entries', () => {
    const dir = tempDir();
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    const preKey = trustKey(hooksPath, 'pre_tool_use');
    const foreignKey = '/other/hooks.json:stop:0:0';
    fs.writeFileSync(
      configPath,
      [
        'model = "keep"',
        '',
        '[hooks.state]',
        `"${preKey}" = "sha256:legacy"`,
        `"${foreignKey}" = "sha256:foreign-flat"`,
        '',
      ].join('\n'),
      'utf8',
    );

    const hooks: Record<string, HookEntry[]> = {
      PreToolUse: [
        { matcher: '.*', hooks: [{ type: 'command', command: GUARD_COMMAND, timeout: 10 }] },
      ],
    };
    syncCodexTrustState(hooksPath, hooks);

    const text = fs.readFileSync(configPath, 'utf8');
    expect(text).toContain(`[hooks.state."${preKey}"]`);
    expect(text).not.toContain('sha256:legacy');
    expect(text).toContain(`"${foreignKey}" = "sha256:foreign-flat"`);
    expect(stateEntry(text, preKey)).toEqual({
      trusted_hash: commandHookHash({
        snakeEvent: 'pre_tool_use',
        matcher: '.*',
        command: GUARD_COMMAND,
        timeoutSec: 10,
      }),
    });

    syncCodexTrustState(hooksPath, hooks);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(text);
  });

  it.skipIf(process.platform === 'win32')('escapes quotes and backslashes in trust keys', () => {
    const root = tempDir();
    const dir = path.join(root, 'codex "quoted" \\ dir');
    fs.mkdirSync(dir, { recursive: true });
    const hooksPath = path.join(dir, 'hooks.json');
    const configPath = path.join(dir, 'config.toml');
    const hooks: Record<string, HookEntry[]> = {
      PreToolUse: [
        { matcher: '.*', hooks: [{ type: 'command', command: GUARD_COMMAND, timeout: 10 }] },
      ],
    };

    syncCodexTrustState(hooksPath, hooks);

    const text = fs.readFileSync(configPath, 'utf8');
    expect(text).toContain('\\"quoted\\"');
    expect(text).toContain('\\\\ dir');
    expect(stateEntry(text, trustKey(hooksPath, 'pre_tool_use'))).toEqual({
      trusted_hash: commandHookHash({
        snakeEvent: 'pre_tool_use',
        matcher: '.*',
        command: GUARD_COMMAND,
        timeoutSec: 10,
      }),
    });

    syncCodexTrustState(hooksPath, hooks);
    expect(fs.readFileSync(configPath, 'utf8')).toBe(text);
  });

  it('round-trips through Codex install and uninstall', () => {
    const projectDir = tempDir();
    const originalConfig = 'model = "keep"\n\n[model_providers.local]\nname = "local"\n';
    const configPath = path.join(projectDir, '.codex', 'config.toml');
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, originalConfig, 'utf8');
    const options = {
      projectId: 'p',
      apiKey: 'sk_test',
      apiUrl: 'https://api.example.test',
      projectDir,
    };

    installCodexHooks(options, 'guard');
    installCodexHooks(options, 'trace');
    const hooksPath = path.join(projectDir, '.codex', 'hooks.json');
    const installed = fs.readFileSync(configPath, 'utf8');
    expect(installed).not.toMatch(/^\[hooks\.state\]$/m);
    const state = readState(installed) ?? {};
    expect(Object.keys(state)).toHaveLength(8);
    for (const [key, value] of Object.entries(state)) {
      expect(key.startsWith(path.resolve(hooksPath) + ':')).toBe(true);
      expect(value).toEqual({ trusted_hash: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
    }
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(hooksPath).mode & 0o777).toBe(0o600);

    uninstallCodexHooks({ projectDir }, 'guard');
    uninstallCodexHooks({ projectDir }, 'trace');
    expect(fs.readFileSync(configPath, 'utf8')).toBe(originalConfig);
  });
});
