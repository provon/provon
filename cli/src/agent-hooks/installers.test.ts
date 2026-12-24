import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { installAntigravityHooks, uninstallAntigravityHooks } from './antigravity.js';
import { installClaudeHooks, uninstallClaudeHooks } from './claude.js';
import {
  installCodebuddyHooks,
  installQoderHooks,
  installQwenHooks,
  installTraeHooks,
  installWorkbuddyHooks,
  qoderSettingsPath,
  traeSettingsPath,
  uninstallCodebuddyHooks,
  uninstallQoderHooks,
  uninstallQwenHooks,
  uninstallTraeHooks,
  uninstallWorkbuddyHooks,
  workbuddySettingsPath,
} from './claude-format-hosts.js';
import { installCodexHooks, uninstallCodexHooks } from './codex.js';
import { installCopilotHooks, uninstallCopilotHooks } from './copilot.js';
import { installCursorHooks, uninstallCursorHooks } from './cursor.js';
import { installDroidHooks, uninstallDroidHooks } from './droid.js';
import {
  hermesConfigPath,
  hermesScriptPath,
  installHermesHooks,
  uninstallHermesHooks,
} from './hermes.js';
import { installKimiHooks, kimiConfigPath, uninstallKimiHooks } from './kimi.js';
import { installMinimaxHooks, minimaxHooksPath, uninstallMinimaxHooks } from './minimax.js';
import { installOmpHooks, uninstallOmpHooks } from './omp.js';
import { installOpencodeHooks, uninstallOpencodeHooks } from './opencode.js';
import { installPiHooks, uninstallPiHooks } from './pi.js';
import { installZcodeHooks, uninstallZcodeHooks, zcodeConfigPath } from './zcode.js';
import { stableNodeExecutable } from './merge.js';
import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';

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

    const configPath = path.join(projectDir, '.codex', 'config.toml');
    const parsedConfig = parseToml(fs.readFileSync(configPath, 'utf8')) as {
      hooks?: { state?: Record<string, { trusted_hash?: string }> };
    };
    const trustState = parsedConfig.hooks?.state ?? {};
    const trustKeys = Object.keys(trustState);
    expect(trustKeys.length).toBeGreaterThan(0);
    expect(
      trustKeys.every((key) => key.startsWith(path.resolve(guardResult.hooksPath) + ':')),
    ).toBe(true);
    expect(trustKeys.every((key) => typeof trustState[key]?.trusted_hash === 'string')).toBe(true);
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(guardResult.hooksPath).mode & 0o777).toBe(0o600);

    uninstallCodexHooks({ projectDir }, 'guard');
    config = readJson(guardResult.hooksPath);
    expect(config.hooks?.PreToolUse).toBeUndefined();
    expect(config.hooks?.PostToolUse).toBeDefined();

    uninstallCodexHooks({ projectDir }, 'trace');
    expect(readJson(guardResult.hooksPath).hooks).toBeUndefined();
    expect(fs.readFileSync(configPath, 'utf8')).not.toContain('hooks.state');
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
    expect(guardSource).toContain('mkdirSync(dirname(file), { recursive: true })');
    expect(guardSource).toContain('mode: 0o600');
    expect(fs.statSync(guard.pluginPath).mode & 0o777).toBe(0o600);

    const trace = installOpencodeHooks({ ...options, projectDir }, 'trace');
    const traceSource = fs.readFileSync(trace.pluginPath, 'utf8');
    expect(trace.pluginPath.endsWith('provon-trace.js')).toBe(true);
    expect(traceSource).not.toContain('tool.execute.before');
    expect(traceSource).toContain('"tool.execute.after"');
    expect(traceSource).toContain('tool_execute_after');
    expect(traceSource).toContain('"experimental.session.compacting"');
    expect(traceSource).toContain('preCompact');
    expect(traceSource).toContain('"hook", "invoke", "opencode"');
    expect(traceSource).toContain('mkdirSync(dirname(file), { recursive: true })');
    expect(fs.existsSync(guard.pluginPath)).toBe(true);
    expect(fs.statSync(trace.pluginPath).mode & 0o777).toBe(0o600);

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
    expect(fs.statSync(guard.extensionPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(trace.extensionPath).mode & 0o777).toBe(0o600);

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

  it('creates the OpenCode plugin log directory with owner-only permissions', async () => {
    const projectDir = tempDir();
    const home = tempDir();
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    try {
      const installed = installOpencodeHooks(
        { ...options, projectDir, guardFailMode: 'closed' },
        'guard',
      );
      const source = fs
        .readFileSync(installed.pluginPath, 'utf8')
        .replace(
          /const LAUNCH = \[[^\n]*\];/,
          `const LAUNCH = ${JSON.stringify(['/nonexistent/provon-bin'])};`,
        );
      const harnessPath = path.join(projectDir, 'harness-log.mjs');
      fs.writeFileSync(harnessPath, source);
      const mod = (await import(pathToFileURL(harnessPath).href)) as {
        ProvonGuard: (ctx: {
          directory: string;
        }) => Promise<Record<string, (input: unknown, output: unknown) => Promise<void>>>;
      };
      const hooks = await mod.ProvonGuard({ directory: projectDir });
      await expect(hooks['tool.execute.before']!({}, { args: {} })).rejects.toThrow(
        /fail-closed|could not be reached/i,
      );
      const logFile = path.join(home, '.provon', 'opencode-plugin.log');
      expect(fs.existsSync(logFile)).toBe(true);
      expect(fs.readFileSync(logFile, 'utf8')).toContain('guard spawn error');
      expect(fs.statSync(logFile).mode & 0o777).toBe(0o600);
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
  });
});

describe('additional agent hook installers', () => {
  it('installs CodeBuddy, Qwen, and Qoder hooks in the Claude settings format', () => {
    for (const [install, uninstall, invokeTarget] of [
      [installCodebuddyHooks, uninstallCodebuddyHooks, 'codebuddy'],
      [installQwenHooks, uninstallQwenHooks, 'qwen'],
      [installQoderHooks, uninstallQoderHooks, 'qoder'],
    ] as const) {
      const projectDir = tempDir();
      const guard = install({ ...options, projectDir }, 'guard');
      let settings = readJson(guard.settingsPath);
      expect(firstHook(settings.hooks!, 'PreToolUse').command).toContain(
        `hook invoke ${invokeTarget} preToolUse`,
      );
      expect(settings.hooks?.PostToolUse).toBeUndefined();

      install({ ...options, projectDir, memoryMode: 'inject' }, 'trace');
      settings = readJson(guard.settingsPath);
      expect(firstHook(settings.hooks!, 'PostToolUse').command).toContain(
        `hook invoke ${invokeTarget} postToolUse`,
      );
      expect(firstHook(settings.hooks!, 'UserPromptSubmit').command).toContain(
        `hook invoke ${invokeTarget} userPromptSubmit`,
      );
      expect(settings.hooks?.Stop).toBeDefined();

      uninstall({ projectDir }, 'guard');
      settings = readJson(guard.settingsPath);
      expect(settings.hooks?.PreToolUse).toBeUndefined();
      expect(settings.hooks?.PostToolUse).toBeDefined();

      uninstall({ projectDir }, 'trace');
      expect(readJson(guard.settingsPath).hooks).toBeUndefined();
    }
  });

  it('prunes Qwen per-turn recall when memory mode is off while keeping lifecycle events', () => {
    const projectDir = tempDir();
    const installed = installQwenHooks({ ...options, projectDir, memoryMode: 'inject' }, 'trace');
    let settings = readJson(installed.settingsPath);
    expect(settings.hooks?.UserPromptSubmit).toBeDefined();
    expect(settings.hooks?.PostToolUseFailure).toBeDefined();
    expect(settings.hooks?.PostCompact).toBeDefined();

    installQwenHooks({ ...options, projectDir, memoryMode: 'off' }, 'trace');
    settings = readJson(installed.settingsPath);
    expect(settings.hooks?.UserPromptSubmit).toBeUndefined();
    expect(settings.hooks?.SessionStart).toBeDefined();
  });

  it('presents Qoder CN under the qoder target and resolves its CN global directory', () => {
    const home = tempDir();
    const configDir = path.join(home, '.qoder-cn');
    expect(qoderSettingsPath(undefined, configDir)).toBe(path.join(configDir, 'settings.json'));

    const global = installQoderHooks({ ...options, configDir }, 'guard');
    expect(global.target).toBe('qoder');
    const settings = readJson(global.settingsPath);
    expect(firstHook(settings.hooks!, 'PreToolUse').command).toContain(
      'hook invoke qoder preToolUse',
    );

    const projectDir = tempDir();
    const project = installQoderHooks({ ...options, projectDir }, 'guard');
    expect(project.settingsPath).toBe(path.join(projectDir, '.qoder', 'settings.json'));
    uninstallQoderHooks({ projectDir }, 'guard');
    expect(readJson(project.settingsPath).hooks).toBeUndefined();
    uninstallQoderHooks({ configDir }, 'guard');
    expect(readJson(global.settingsPath).hooks).toBeUndefined();
  });

  it('installs Droid hooks as a direct event map without the hooks wrapper', () => {
    const projectDir = tempDir();
    const guard = installDroidHooks({ ...options, projectDir }, 'guard');
    let config = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as Record<
      string,
      HookEntryJson[]
    >;
    expect(config.PreToolUse).toBeDefined();
    expect(config.PostToolUse).toBeUndefined();
    expect((config.PreToolUse![0]!.hooks ?? [])[0]!.command).toContain(
      'hook invoke droid preToolUse',
    );
    expect((config as { hooks?: unknown }).hooks).toBeUndefined();

    installDroidHooks({ ...options, projectDir }, 'trace');
    config = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as Record<
      string,
      HookEntryJson[]
    >;
    expect((config.PostToolUse![0]!.hooks ?? [])[0]!.command).toContain(
      'hook invoke droid postToolUse',
    );
    expect(config.SessionEnd).toBeDefined();

    uninstallDroidHooks({ projectDir }, 'guard');
    config = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as Record<
      string,
      HookEntryJson[]
    >;
    expect(config.PreToolUse).toBeUndefined();
    expect(config.PostToolUse).toBeDefined();

    uninstallDroidHooks({ projectDir }, 'trace');
    expect(fs.existsSync(guard.hooksPath)).toBe(false);
  });

  it('installs Antigravity hooks in the provon hook set and preserves other sets', () => {
    interface AntigravitySet {
      PreToolUse?: Array<{ hooks?: Array<{ command?: string }> }>;
      PostToolUse?: unknown;
      SessionStart?: Array<{ command?: string }>;
      Stop?: Array<{ command?: string }>;
    }
    interface AntigravityFile {
      other?: unknown;
      provon?: AntigravitySet;
    }
    const projectDir = tempDir();
    const hooksPath = path.join(projectDir, '.agents', 'hooks.json');
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify({
        other: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'other' }] }] },
      }),
    );

    const guard = installAntigravityHooks({ ...options, projectDir }, 'guard');
    let data = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as AntigravityFile;
    expect(data.other).toBeDefined();
    expect(data.provon?.PreToolUse).toBeDefined();
    expect(data.provon?.PostToolUse).toBeUndefined();
    expect(data.provon?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
      'hook invoke antigravity preToolUse',
    );

    installAntigravityHooks({ ...options, projectDir }, 'trace');
    data = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as AntigravityFile;
    expect(data.provon?.PostToolUse).toBeDefined();
    expect(data.provon?.SessionStart?.[0]?.command).toContain(
      'hook invoke antigravity sessionStart',
    );
    expect(data.provon?.Stop?.[0]?.command).toContain('hook invoke antigravity stop');

    uninstallAntigravityHooks({ projectDir }, 'guard');
    data = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as AntigravityFile;
    expect(data.provon?.PreToolUse).toBeUndefined();
    expect(data.provon?.PostToolUse).toBeDefined();

    uninstallAntigravityHooks({ projectDir }, 'trace');
    data = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as AntigravityFile;
    expect(data.provon).toBeUndefined();
    expect(data.other).toBeDefined();
  });

  it('installs Copilot hooks in a Provon-owned JSON file with bash handlers', () => {
    const projectDir = tempDir();
    const guard = installCopilotHooks({ ...options, projectDir }, 'guard');
    expect(guard.hooksPath.endsWith(path.join('.github', 'hooks', 'provon.json'))).toBe(true);
    let config = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as {
      version?: number;
      hooks?: Record<string, Array<{ type: string; bash?: string; timeoutSec?: number }>>;
    };
    expect(config.version).toBe(1);
    expect(config.hooks?.preToolUse?.[0]?.bash).toContain('hook invoke copilot preToolUse');
    expect(config.hooks?.preToolUse?.[0]?.timeoutSec).toBe(10);
    expect(config.hooks?.postToolUse).toBeUndefined();

    installCopilotHooks({ ...options, projectDir }, 'trace');
    config = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as typeof config;
    expect(config.hooks?.postToolUse?.[0]?.bash).toContain('hook invoke copilot postToolUse');
    expect(config.hooks?.agentStop).toBeDefined();

    uninstallCopilotHooks({ projectDir }, 'guard');
    config = JSON.parse(fs.readFileSync(guard.hooksPath, 'utf8')) as typeof config;
    expect(config.hooks?.preToolUse).toBeUndefined();
    expect(config.hooks?.postToolUse).toBeDefined();

    uninstallCopilotHooks({ projectDir }, 'trace');
    expect(fs.existsSync(guard.hooksPath)).toBe(false);
  });

  it('generates Oh-My-Pi guard and trace extensions with the omp source token', () => {
    const projectDir = tempDir();
    const guard = installOmpHooks({ ...options, projectDir }, 'guard');
    const guardSource = fs.readFileSync(guard.extensionPath, 'utf8');
    expect(
      guard.extensionPath.endsWith(path.join('.omp', 'extensions', 'provon-omp-guard.ts')),
    ).toBe(true);
    expect(guardSource).toContain('Provon OMP guard extension');
    expect(guardSource).toContain('"hook", "invoke", "omp", "preToolUse"');

    const trace = installOmpHooks({ ...options, projectDir }, 'trace');
    const traceSource = fs.readFileSync(trace.extensionPath, 'utf8');
    expect(traceSource).toContain('Provon OMP trace extension');
    expect(traceSource).toContain('"hook", "invoke", "omp", hookName');
    expect(traceSource).not.toContain('tool_call');

    uninstallOmpHooks({ projectDir }, 'guard');
    expect(fs.existsSync(guard.extensionPath)).toBe(false);
    expect(fs.existsSync(trace.extensionPath)).toBe(true);
  });

  it('uses PI_CODING_AGENT_DIR and the ~/.omp/agent default for omp installs', () => {
    const home = tempDir();
    const agentDir = tempDir();
    const ignoredDir = tempDir();
    const previous = {
      HOME: process.env.HOME,
      PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
      OMP_CODING_AGENT_DIR: process.env.OMP_CODING_AGENT_DIR,
    };
    process.env.HOME = home;
    try {
      process.env.PI_CODING_AGENT_DIR = agentDir;
      process.env.OMP_CODING_AGENT_DIR = ignoredDir;
      const configured = installOmpHooks({ ...options }, 'guard');
      expect(configured.scope).toBe('global');
      expect(configured.extensionPath).toBe(
        path.join(agentDir, 'extensions', 'provon-omp-guard.ts'),
      );
      expect(fs.existsSync(configured.extensionPath)).toBe(true);
      expect(fs.statSync(configured.extensionPath).mode & 0o777).toBe(0o600);

      delete process.env.PI_CODING_AGENT_DIR;
      process.env.OMP_CODING_AGENT_DIR = ignoredDir;
      const fallback = installOmpHooks({ ...options }, 'trace');
      expect(fallback.extensionPath).toBe(
        path.join(home, '.omp', 'agent', 'extensions', 'provon-omp-trace.ts'),
      );
      expect(fs.existsSync(fallback.extensionPath)).toBe(true);
      expect(fs.existsSync(path.join(ignoredDir, 'extensions'))).toBe(false);
    } finally {
      if (previous.HOME === undefined) delete process.env.HOME;
      else process.env.HOME = previous.HOME;
      if (previous.PI_CODING_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous.PI_CODING_AGENT_DIR;
      if (previous.OMP_CODING_AGENT_DIR === undefined) delete process.env.OMP_CODING_AGENT_DIR;
      else process.env.OMP_CODING_AGENT_DIR = previous.OMP_CODING_AGENT_DIR;
    }
  });

  it('installs Kimi hooks into config.toml while preserving comments and foreign hooks', () => {
    const home = tempDir();
    const previous = process.env.KIMI_CODE_HOME;
    process.env.KIMI_CODE_HOME = home;
    try {
      const configPath = kimiConfigPath();
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(
        configPath,
        [
          '# keep this comment',
          'default_model = "kimi-code/k3"',
          '',
          '[[hooks]]',
          'event = "Notification"',
          'command = "other-tool notify"',
          '',
        ].join('\n'),
      );

      const guard = installKimiHooks({ ...options, projectDir: tempDir() }, 'guard');
      expect(guard.scope).toBe('global');
      expect(guard.notice).toContain('user-level');
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
      let parsed = parseToml(fs.readFileSync(configPath, 'utf8')) as {
        default_model?: string;
        hooks?: Array<{ event: string; command: string; timeout?: number }>;
      };
      expect(parsed.default_model).toBe('kimi-code/k3');
      expect(parsed.hooks?.some((hook) => hook.command === 'other-tool notify')).toBe(true);
      const guardHook = parsed.hooks?.find((hook) => hook.event === 'PreToolUse');
      expect(guardHook?.command).toContain('hook invoke kimi preToolUse');
      expect(guardHook?.timeout).toBe(10);
      expect(fs.readFileSync(configPath, 'utf8')).toContain('# keep this comment');

      installKimiHooks({ ...options, memoryMode: 'inject' }, 'trace');
      parsed = parseToml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      expect(parsed.hooks?.some((hook) => hook.event === 'PostToolUse')).toBe(true);
      expect(parsed.hooks?.some((hook) => hook.event === 'UserPromptSubmit')).toBe(true);

      installKimiHooks({ ...options, memoryMode: 'off' }, 'trace');
      parsed = parseToml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      expect(parsed.hooks?.some((hook) => hook.event === 'UserPromptSubmit')).toBe(false);
      expect(parsed.hooks?.some((hook) => hook.event === 'SessionStart')).toBe(true);

      uninstallKimiHooks({}, 'guard');
      parsed = parseToml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      expect(parsed.hooks?.some((hook) => hook.event === 'PreToolUse')).toBe(false);
      expect(parsed.hooks?.some((hook) => hook.event === 'PostToolUse')).toBe(true);

      uninstallKimiHooks({}, 'trace');
      parsed = parseToml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      expect(parsed.hooks).toEqual([
        expect.objectContaining({ event: 'Notification', command: 'other-tool notify' }),
      ]);
      expect(fs.readFileSync(configPath, 'utf8')).toContain('# keep this comment');
    } finally {
      if (previous === undefined) delete process.env.KIMI_CODE_HOME;
      else process.env.KIMI_CODE_HOME = previous;
    }
  });

  it('installs Hermes shell hooks with executable wrappers and YAML preservation', () => {
    const home = tempDir();
    const previous = process.env.HERMES_HOME;
    process.env.HERMES_HOME = home;
    try {
      const configPath = hermesConfigPath();
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(
        configPath,
        [
          '# top comment',
          'model: test-model',
          'hooks:',
          '  outbound:',
          '    - url: https://example.test/webhook',
          '  pre_tool_call:',
          '    - command: "other-tool check"',
          '',
        ].join('\n'),
      );

      const guard = installHermesHooks(
        { ...options, projectDir: tempDir(), guardFailMode: 'closed' },
        'guard',
      );
      expect(guard.scope).toBe('global');
      const guardScript = hermesScriptPath('guard');
      expect(fs.statSync(guardScript).mode & 0o777).toBe(0o700);
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
      const scriptText = fs.readFileSync(guardScript, 'utf8');
      expect(scriptText).toContain('exec ');
      expect(scriptText).toContain('PROVON_TRACE_CONFIG=');
      expect(scriptText).toContain('"$@"');

      let parsed = parseYaml(fs.readFileSync(configPath, 'utf8')) as {
        model?: string;
        hooks?: Record<string, Array<Record<string, unknown>>>;
      };
      expect(parsed.model).toBe('test-model');
      expect(parsed.hooks?.outbound).toBeDefined();
      const entries = parsed.hooks?.pre_tool_call ?? [];
      expect(entries.some((entry) => entry.command === 'other-tool check')).toBe(true);
      const ours = entries.find((entry) => String(entry.command).includes('provon-guard.sh'));
      expect(ours?.command).toContain('hook invoke hermes preToolUse');
      expect(ours?.timeout).toBe(10);
      expect(ours?.fail_closed).toBe(true);
      expect(fs.readFileSync(configPath, 'utf8')).toContain('# top comment');

      installHermesHooks(options, 'trace');
      parsed = parseYaml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      const preLlm = (parsed.hooks?.pre_llm_call ?? [])[0];
      const postLlm = (parsed.hooks?.post_llm_call ?? [])[0];
      expect(String(preLlm?.command)).toContain('hook invoke hermes preLlmCall');
      expect(String(postLlm?.command)).toContain('hook invoke hermes postLlmCall');
      expect(fs.readFileSync(hermesScriptPath('trace'), 'utf8')).toContain('PROVON_TRACE_CONFIG=');
      expect(fs.statSync(hermesScriptPath('trace')).mode & 0o777).toBe(0o700);

      uninstallHermesHooks({}, 'guard');
      parsed = parseYaml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      expect(
        (parsed.hooks?.pre_tool_call ?? []).some((entry) => entry.command === 'other-tool check'),
      ).toBe(true);
      expect(fs.existsSync(guardScript)).toBe(false);

      uninstallHermesHooks({}, 'trace');
      parsed = parseYaml(fs.readFileSync(configPath, 'utf8')) as typeof parsed;
      expect(parsed.hooks?.pre_llm_call).toBeUndefined();
      expect(parsed.hooks?.post_llm_call).toBeUndefined();
      expect(parsed.hooks?.outbound).toBeDefined();
    } finally {
      if (previous === undefined) delete process.env.HERMES_HOME;
      else process.env.HERMES_HOME = previous;
    }
  });

  it('writes corrupt-config backups readable only by the owner for Kimi and Hermes', () => {
    const kimiHome = tempDir();
    const previousKimi = process.env.KIMI_CODE_HOME;
    process.env.KIMI_CODE_HOME = kimiHome;
    try {
      const configPath = kimiConfigPath();
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, 'broken = [\n', 'utf8');
      const installed = installKimiHooks({ ...options, projectDir: tempDir() }, 'guard');
      expect(installed.configBackup).toBeTruthy();
      expect(fs.statSync(installed.configBackup!).mode & 0o777).toBe(0o600);
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    } finally {
      if (previousKimi === undefined) delete process.env.KIMI_CODE_HOME;
      else process.env.KIMI_CODE_HOME = previousKimi;
    }

    const hermesHome = tempDir();
    const previousHermes = process.env.HERMES_HOME;
    process.env.HERMES_HOME = hermesHome;
    try {
      const configPath = hermesConfigPath();
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, 'hooks: [\n', 'utf8');
      const installed = installHermesHooks({ ...options, projectDir: tempDir() }, 'guard');
      expect(installed.configBackup).toBeTruthy();
      expect(fs.statSync(installed.configBackup!).mode & 0o777).toBe(0o600);
      expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    } finally {
      if (previousHermes === undefined) delete process.env.HERMES_HOME;
      else process.env.HERMES_HOME = previousHermes;
    }
  });

  it('installs ZCode hooks under hooks.events and enables them', () => {
    const projectDir = tempDir();
    const hooksPath = zcodeConfigPath(projectDir);
    fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
    fs.writeFileSync(
      hooksPath,
      JSON.stringify({
        hooks: {
          timeoutMs: 60000,
          custom: true,
          events: { Stop: [{ hooks: [{ type: 'command', command: 'other' }] }] },
        },
        other: 'kept',
      }),
    );

    installZcodeHooks({ ...options, projectDir }, 'guard');
    let config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as {
      other?: string;
      hooks?: {
        enabled?: boolean;
        timeoutMs?: number;
        custom?: boolean;
        events?: Record<string, Array<{ hooks?: Array<{ command?: string; timeout?: number }> }>>;
      };
    };
    expect(config.other).toBe('kept');
    expect(config.hooks?.enabled).toBe(true);
    expect(config.hooks?.timeoutMs).toBe(60000);
    expect(config.hooks?.custom).toBe(true);
    expect(config.hooks?.events?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
      'hook invoke zcode preToolUse',
    );
    expect(config.hooks?.events?.Stop?.[0]?.hooks?.[0]?.command).toBe('other');

    installZcodeHooks({ ...options, projectDir, memoryMode: 'inject' }, 'trace');
    config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
    expect(config.hooks?.events?.PostToolUse?.[0]?.hooks?.[0]?.command).toContain(
      'hook invoke zcode postToolUse',
    );
    expect(config.hooks?.events?.UserPromptSubmit).toBeDefined();
    installZcodeHooks({ ...options, projectDir, memoryMode: 'off' }, 'trace');
    config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
    expect(config.hooks?.events?.UserPromptSubmit).toBeUndefined();
    expect(config.hooks?.events?.SessionStart).toBeDefined();

    uninstallZcodeHooks({ projectDir }, 'guard');
    config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
    expect(config.hooks?.events?.PreToolUse).toBeUndefined();
    expect(config.hooks?.events?.PostToolUse).toBeDefined();

    uninstallZcodeHooks({ projectDir }, 'trace');
    config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
    expect(config.hooks?.events?.PostToolUse).toBeUndefined();
    expect(config.hooks?.events?.Stop?.[0]?.hooks?.[0]?.command).toBe('other');
  });

  it('installs MiniMax Code hooks with enabled user/workspace files and bounded timeouts', () => {
    const projectDir = tempDir();
    const dataDir = tempDir();
    const previousMinimax = process.env.MINIMAX_DATA_DIR;
    const previousMavis = process.env.MAVIS_DATA_DIR;
    process.env.MINIMAX_DATA_DIR = dataDir;
    delete process.env.MAVIS_DATA_DIR;
    try {
      const hooksPath = minimaxHooksPath();
      const guard = installMinimaxHooks({ ...options }, 'guard');
      expect(guard.hooksPath).toBe(path.join(dataDir, 'hooks.json'));
      let config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as {
        enabled?: boolean;
        hooks?: Record<
          string,
          Array<{
            matcher?: string;
            hooks?: Array<{ type?: string; command?: string; timeout?: number }>;
          }>
        >;
      };
      expect(config.enabled).toBe(true);
      expect(config.hooks?.PreToolUse?.[0]?.matcher).toBe('*');
      expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke minimax preToolUse',
      );
      expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]?.timeout).toBe(10);
      expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]?.type).toBe('command');

      installMinimaxHooks({ ...options, memoryMode: 'inject' }, 'trace');
      config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
      expect(config.hooks?.PostToolUse?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke minimax postToolUse',
      );
      expect(config.hooks?.UserPromptSubmit).toBeDefined();
      installMinimaxHooks({ ...options, memoryMode: 'off' }, 'trace');
      config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
      expect(config.hooks?.UserPromptSubmit).toBeUndefined();
      expect(config.hooks?.SessionStart).toBeDefined();

      uninstallMinimaxHooks({}, 'guard');
      config = JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as typeof config;
      expect(config.hooks?.PreToolUse).toBeUndefined();
      expect(config.hooks?.PostToolUse).toBeDefined();
      uninstallMinimaxHooks({}, 'trace');
      expect(fs.existsSync(hooksPath)).toBe(false);

      const projectHooksPath = minimaxHooksPath(projectDir);
      const projectInstall = installMinimaxHooks({ ...options, projectDir }, 'guard');
      expect(projectInstall.scope).toBe('project');
      expect(projectHooksPath.endsWith(path.join('.minimax', 'hooks.json'))).toBe(true);
      expect(JSON.parse(fs.readFileSync(projectHooksPath, 'utf8')).hooks.PreToolUse).toBeDefined();
    } finally {
      if (previousMinimax === undefined) delete process.env.MINIMAX_DATA_DIR;
      else process.env.MINIMAX_DATA_DIR = previousMinimax;
      if (previousMavis === undefined) delete process.env.MAVIS_DATA_DIR;
      else process.env.MAVIS_DATA_DIR = previousMavis;
    }
  });

  it('installs TRAE hooks with versioned hooks.json and project scope', () => {
    const home = tempDir();
    const previous = process.env.TRAE_HOME;
    process.env.TRAE_HOME = home;
    try {
      const globalPath = traeSettingsPath(undefined, home);
      expect(globalPath).toBe(path.join(home, 'hooks.json'));
      fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(globalPath, JSON.stringify({ version: 1, other: 'kept' }));

      const guard = installTraeHooks({ ...options, configDir: home }, 'guard');
      expect(guard.scope).toBe('global');
      let config = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as {
        version?: number;
        other?: string;
        hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<{ command?: string }> }>>;
      };
      expect(config.version).toBe(1);
      expect(config.other).toBe('kept');
      expect(config.hooks?.PreToolUse?.[0]?.matcher).toBe('*');
      expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke trae preToolUse',
      );

      const projectDir = tempDir();
      installTraeHooks({ ...options, projectDir }, 'trace');
      const projectPath = traeSettingsPath(projectDir);
      config = JSON.parse(fs.readFileSync(projectPath, 'utf8')) as typeof config;
      expect(config.hooks?.PostToolUse?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke trae postToolUse',
      );
      expect(config.hooks?.Stop).toBeDefined();
      expect(config.hooks?.SessionStart).toBeDefined();
      expect(config.hooks?.UserPromptSubmit).toBeUndefined();

      installTraeHooks({ ...options, projectDir, memoryMode: 'inject' }, 'trace');
      config = JSON.parse(fs.readFileSync(projectPath, 'utf8')) as typeof config;
      expect(config.hooks?.UserPromptSubmit?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke trae userPromptSubmit',
      );

      uninstallTraeHooks({ projectDir }, 'trace');
      config = JSON.parse(fs.readFileSync(projectPath, 'utf8')) as typeof config;
      expect(config.hooks?.PostToolUse).toBeUndefined();
      uninstallTraeHooks({ configDir: home }, 'guard');
      config = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as typeof config;
      expect(config.hooks?.PreToolUse).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.TRAE_HOME;
      else process.env.TRAE_HOME = previous;
    }
  });

  it('installs WorkBuddy hooks into ~/.workbuddy/settings.json and project settings', () => {
    const home = tempDir();
    const previous = process.env.WORKBUDDY_CONFIG_DIR;
    process.env.WORKBUDDY_CONFIG_DIR = home;
    try {
      const globalPath = workbuddySettingsPath(undefined, home);
      expect(globalPath).toBe(path.join(home, 'settings.json'));
      const guard = installWorkbuddyHooks({ ...options, configDir: home }, 'guard');
      expect(guard.scope).toBe('global');
      let config = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as {
        hooks?: Record<string, Array<{ matcher?: string; hooks?: Array<{ command?: string }> }>>;
      };
      expect(config.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke workbuddy preToolUse',
      );
      installWorkbuddyHooks({ ...options, configDir: home, memoryMode: 'inject' }, 'trace');
      config = JSON.parse(fs.readFileSync(globalPath, 'utf8')) as typeof config;
      expect(config.hooks?.PostToolUse?.[0]?.hooks?.[0]?.command).toContain(
        'hook invoke workbuddy postToolUse',
      );
      expect(config.hooks?.PostToolUseFailure).toBeDefined();
      expect(config.hooks?.UserPromptSubmit).toBeDefined();
      expect(config.hooks?.SessionEnd).toBeDefined();

      const projectDir = tempDir();
      installWorkbuddyHooks({ ...options, projectDir }, 'guard');
      const projectPath = workbuddySettingsPath(projectDir);
      expect(projectPath.endsWith(path.join('.workbuddy', 'settings.json'))).toBe(true);
      expect(JSON.parse(fs.readFileSync(projectPath, 'utf8')).hooks.PreToolUse).toBeDefined();
      uninstallWorkbuddyHooks({ projectDir }, 'guard');
      expect(JSON.parse(fs.readFileSync(projectPath, 'utf8')).hooks).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.WORKBUDDY_CONFIG_DIR;
      else process.env.WORKBUDDY_CONFIG_DIR = previous;
    }
  });
});
