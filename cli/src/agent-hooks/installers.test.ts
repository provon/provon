import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { installClaudeHooks, uninstallClaudeHooks } from './claude.js';
import { installCodexHooks, uninstallCodexHooks } from './codex.js';
import { installCursorHooks, uninstallCursorHooks } from './cursor.js';
import { installOpencodeHooks, uninstallOpencodeHooks } from './opencode.js';
import { installPiHooks, uninstallPiHooks } from './pi.js';
import { stableNodeExecutable } from './merge.js';

interface HookCommandJson {
  command?: string;
  timeout?: number;
  async?: boolean;
}

interface HookEntryJson {
  hooks?: HookCommandJson[];
  command?: string;
  timeout?: number;
}

interface HookFileJson {
  hooks?: Record<string, HookEntryJson[]>;
  version?: number;
}

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-hooks-'));
  dirs.push(dir);
  return dir;
}

function readJson(file: string): HookFileJson {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as HookFileJson;
}

/** First hook command of an event, covering grouped and Cursor's flat entries. */
function firstHook(events: Record<string, HookEntryJson[]>, event: string): HookCommandJson {
  const entry = events[event]![0]!;
  return (entry.hooks ?? [entry])[0]!;
}

const options = {
  projectId: 'project_1',
  apiKey: 'sk_test',
  apiUrl: 'https://api.example.test',
  otelUrl: 'https://otel.example.test/v1',
};

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('hook installers', () => {
  it('installs Claude guard and trace hooks independently', () => {
    const projectDir = tempDir();
    const guardResult = installClaudeHooks({ ...options, projectDir }, 'guard');
    let settings = readJson(guardResult.settingsPath);

    const guard = firstHook(settings.hooks!, 'PreToolUse');
    // The launcher is an absolute node + entry pair (no PATH-dependent bare `provon`).
    expect(guard.command).toMatch(/'[^']+' hook invoke claude preToolUse$/);
    expect(guard.command).toContain(stableNodeExecutable());
    expect(guard.async).toBeUndefined();
    expect(guard.timeout).toBe(10);
    expect(settings.hooks?.PostToolUse).toBeUndefined();

    installClaudeHooks({ ...options, projectDir }, 'trace');
    settings = readJson(guardResult.settingsPath);
    expect(firstHook(settings.hooks!, 'PreToolUse').command).toContain(
      'hook invoke claude preToolUse',
    );
    expect(firstHook(settings.hooks!, 'PostToolUse').command).toContain(
      'hook invoke claude postToolUse',
    );
    expect(firstHook(settings.hooks!, 'Stop').command).toContain('hook invoke claude stop');

    uninstallClaudeHooks({ projectDir }, 'guard');
    settings = readJson(guardResult.settingsPath);
    expect(settings.hooks?.PreToolUse).toBeUndefined();
    expect(settings.hooks?.PostToolUse).toBeDefined();

    uninstallClaudeHooks({ projectDir }, 'trace');
    expect(readJson(guardResult.settingsPath).hooks).toBeUndefined();
  });

  it('installs Codex guard and trace hooks independently with trust state', () => {
    const projectDir = tempDir();
    const guardResult = installCodexHooks({ ...options, projectDir }, 'guard');
    let config = readJson(guardResult.hooksPath);

    expect(firstHook(config.hooks!, 'PreToolUse').command).toMatch(
      /'[^']+' hook invoke codex preToolUse$/,
    );
    expect(config.hooks?.PostToolUse).toBeUndefined();

    installCodexHooks({ ...options, projectDir }, 'trace');
    config = readJson(guardResult.hooksPath);
    expect(firstHook(config.hooks!, 'PreToolUse').command).toContain(
      'hook invoke codex preToolUse',
    );
    expect(firstHook(config.hooks!, 'PostToolUse').command).toContain(
      'hook invoke codex postToolUse',
    );

    uninstallCodexHooks({ projectDir }, 'guard');
    config = readJson(guardResult.hooksPath);
    expect(config.hooks?.PreToolUse).toBeUndefined();
    expect(config.hooks?.PostToolUse).toBeDefined();

    uninstallCodexHooks({ projectDir }, 'trace');
    expect(readJson(guardResult.hooksPath).hooks).toBeUndefined();
  });

  it('installs Cursor guard and trace hooks as independent flat entries', () => {
    const projectDir = tempDir();
    const guardResult = installCursorHooks({ ...options, projectDir }, 'guard');
    let config = readJson(guardResult.hooksPath);

    const guard = firstHook(config.hooks!, 'preToolUse');
    expect(guard.command).toMatch(/'[^']+' hook invoke cursor preToolUse$/);
    expect(guard.timeout).toBe(10);
    expect(config.hooks?.stop).toBeUndefined();

    installCursorHooks({ ...options, projectDir }, 'trace');
    config = readJson(guardResult.hooksPath);
    expect(firstHook(config.hooks!, 'preToolUse').command).toContain(
      'hook invoke cursor preToolUse',
    );
    expect(firstHook(config.hooks!, 'stop').command).toContain('hook invoke cursor stop');

    uninstallCursorHooks({ projectDir }, 'guard');
    config = readJson(guardResult.hooksPath);
    expect(config.hooks?.preToolUse).toBeUndefined();
    expect(config.hooks?.stop).toBeDefined();

    uninstallCursorHooks({ projectDir }, 'trace');
    expect(readJson(guardResult.hooksPath).hooks).toBeUndefined();
  });

  it('registers the complete high-value lifecycle event set', () => {
    const claudeDir = tempDir();
    const claudeResult = installClaudeHooks({ ...options, projectDir: claudeDir }, 'guard');
    installClaudeHooks({ ...options, projectDir: claudeDir }, 'trace');
    const claudeEvents = Object.keys(readJson(claudeResult.settingsPath).hooks ?? {}).sort();
    expect(claudeEvents).toEqual(
      [
        'PreToolUse',
        'PostToolUse',
        'Stop',
        'SubagentStop',
        'PreCompact',
        'SessionStart',
        'SessionEnd',
      ].sort(),
    );

    const codexDir = tempDir();
    const codexResult = installCodexHooks({ ...options, projectDir: codexDir }, 'guard');
    installCodexHooks({ ...options, projectDir: codexDir }, 'trace');
    const codexEvents = Object.keys(readJson(codexResult.hooksPath).hooks ?? {}).sort();
    expect(codexEvents).toEqual(
      [
        'PreToolUse',
        'PostToolUse',
        'Stop',
        'SubagentStop',
        'PreCompact',
        'PostCompact',
        'SessionStart',
        'SessionEnd',
      ].sort(),
    );

    const cursorDir = tempDir();
    const cursorResult = installCursorHooks({ ...options, projectDir: cursorDir }, 'guard');
    installCursorHooks({ ...options, projectDir: cursorDir }, 'trace');
    const cursorEvents = Object.keys(readJson(cursorResult.hooksPath).hooks ?? {}).sort();
    expect(cursorEvents).toEqual(
      [
        'preToolUse',
        'postToolUse',
        'postToolUseFailure',
        'stop',
        'subagentStop',
        'preCompact',
        'sessionStart',
        'sessionEnd',
      ].sort(),
    );
  });

  it('registers per-turn recall events in inject mode and prunes them when memory is off', () => {
    // Claude: UserPromptSubmit is a grouped matcher entry.
    const claudeDir = tempDir();
    const claudeInject = installClaudeHooks(
      { ...options, projectDir: claudeDir, memoryMode: 'inject' },
      'trace',
    );
    let settings = readJson(claudeInject.settingsPath);
    const submit = firstHook(settings.hooks!, 'UserPromptSubmit');
    expect(submit.command).toContain('hook invoke claude userPromptSubmit');
    expect(submit.command).toContain('"memory_mode":"inject"');
    expect(submit.timeout).toBe(10);

    // A foreign hook on the same event must survive the memory-off switch.
    settings.hooks!.UserPromptSubmit!.push({
      matcher: '*',
      hooks: [{ type: 'command', command: 'other-tool --prompt' }],
    });
    fs.writeFileSync(claudeInject.settingsPath, JSON.stringify(settings));

    installClaudeHooks({ ...options, projectDir: claudeDir, memoryMode: 'off' }, 'trace');
    settings = readJson(claudeInject.settingsPath);
    expect(settings.hooks?.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.command).toBe('other-tool --prompt');
    expect(settings.hooks?.SessionStart).toBeDefined();

    // Cursor: beforeSubmitPrompt is a flat handler entry.
    const cursorDir = tempDir();
    const cursorInject = installCursorHooks(
      { ...options, projectDir: cursorDir, memoryMode: 'inject' },
      'trace',
    );
    const cursorConfig = readJson(cursorInject.hooksPath);
    const cursorSubmit = firstHook(cursorConfig.hooks!, 'beforeSubmitPrompt');
    expect(cursorSubmit.command).toContain('hook invoke cursor beforeSubmitPrompt');
    expect(cursorSubmit.command).toContain('"memory_mode":"inject"');

    installCursorHooks({ ...options, projectDir: cursorDir, memoryMode: 'off' }, 'trace');
    expect(readJson(cursorInject.hooksPath).hooks?.beforeSubmitPrompt).toBeUndefined();
    expect(readJson(cursorInject.hooksPath).hooks?.sessionStart).toBeDefined();
  });

  it('does not register per-turn recall when memory mode is omitted/off', () => {
    const claudeDir = tempDir();
    const result = installClaudeHooks({ ...options, projectDir: claudeDir }, 'trace');
    expect(readJson(result.settingsPath).hooks?.UserPromptSubmit).toBeUndefined();

    const cursorDir = tempDir();
    const cursorResult = installCursorHooks(
      { ...options, projectDir: cursorDir, memoryMode: 'off' },
      'trace',
    );
    expect(readJson(cursorResult.hooksPath).hooks?.beforeSubmitPrompt).toBeUndefined();
  });

  it('generates separate OpenCode guard and trace plugin files', () => {
    const projectDir = tempDir();
    const guard = installOpencodeHooks({ ...options, projectDir }, 'guard');
    const guardSource = fs.readFileSync(guard.pluginPath, 'utf8');
    expect(guard.pluginPath.endsWith('provon-guard.js')).toBe(true);
    expect(guardSource).toContain('"tool.execute.before"');
    expect(guardSource).toContain('"hook", "invoke", "opencode", "preToolUse"');

    const trace = installOpencodeHooks({ ...options, projectDir }, 'trace');
    const traceSource = fs.readFileSync(trace.pluginPath, 'utf8');
    expect(trace.pluginPath.endsWith('provon-trace.js')).toBe(true);
    expect(traceSource).not.toContain('tool.execute.before');
    expect(traceSource).toContain('"tool.execute.after"');
    expect(traceSource).toContain('tool_execute_after');
    expect(traceSource).toContain('"experimental.session.compacting"');
    expect(traceSource).toContain('preCompact');
    expect(traceSource).toContain('"hook", "invoke", "opencode"');
    expect(fs.existsSync(guard.pluginPath)).toBe(true);

    uninstallOpencodeHooks({ projectDir }, 'guard');
    expect(fs.existsSync(guard.pluginPath)).toBe(false);
    expect(fs.existsSync(trace.pluginPath)).toBe(true);
  });

  it('generates separate Pi guard and trace extensions', () => {
    const projectDir = tempDir();
    const guard = installPiHooks({ ...options, projectDir }, 'guard');
    const guardSource = fs.readFileSync(guard.extensionPath, 'utf8');
    expect(guard.extensionPath.endsWith('provon-guard.ts')).toBe(true);
    expect(guardSource).toContain('pi.on("tool_call"');
    expect(guardSource).toContain('"hook", "invoke", "pi", "preToolUse"');

    const trace = installPiHooks({ ...options, projectDir }, 'trace');
    const traceSource = fs.readFileSync(trace.extensionPath, 'utf8');
    expect(trace.extensionPath.endsWith('provon-trace.ts')).toBe(true);
    expect(traceSource).not.toContain('pi.on("tool_call"');
    expect(traceSource).toContain('pi.on("tool_result"');
    expect(traceSource).toContain('pi.on("tool_execution_end"');
    expect(traceSource).toContain('pi.on("turn_end"');
    expect(traceSource).toContain('"hook", "invoke", "pi"');
    expect(fs.existsSync(guard.extensionPath)).toBe(true);

    uninstallPiHooks({ projectDir }, 'guard');
    expect(fs.existsSync(guard.extensionPath)).toBe(false);
    expect(fs.existsSync(trace.extensionPath)).toBe(true);
  });

  it('honors the baked fail mode when the generated OpenCode wrapper cannot spawn provon', async () => {
    const projectDir = tempDir();
    const emptyBin = tempDir();
    const oldPath = process.env.PATH;
    process.env.PATH = '';
    try {
      for (const [mode, shouldBlock] of [
        ['closed', true],
        ['open', false],
      ] as const) {
        const installed = installOpencodeHooks(
          { ...options, projectDir, guardFailMode: mode },
          'guard',
        );
        const source = fs
          .readFileSync(installed.pluginPath, 'utf8')
          .replace(/const NODE_DIR = "[^"]*";/, `const NODE_DIR = ${JSON.stringify(emptyBin)};`)
          .replace('const GUARD_TIMEOUT_MS = 12000;', 'const GUARD_TIMEOUT_MS = 200;');
        const harnessPath = path.join(projectDir, `harness-${mode}.mjs`);
        fs.writeFileSync(harnessPath, source);
        const mod = (await import(pathToFileURL(harnessPath).href)) as {
          ProvonGuard: (ctx: {
            directory: string;
          }) => Promise<Record<string, (input: unknown, output: unknown) => Promise<void>>>;
        };
        const hooks = await mod.ProvonGuard({ directory: projectDir });
        const before = hooks['tool.execute.before']!;
        if (shouldBlock) {
          await expect(before({}, { args: {} })).rejects.toThrow(
            /fail-closed|could not be reached/i,
          );
        } else {
          await expect(before({}, { args: {} })).resolves.toBeUndefined();
        }
      }
    } finally {
      process.env.PATH = oldPath;
    }
  });
});
