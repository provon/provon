import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { installClaudeHooks, uninstallClaudeHooks } from './claude.js';
import { installCodexHooks, uninstallCodexHooks } from './codex.js';
import { installCursorHooks, uninstallCursorHooks } from './cursor.js';
import { dshBundleGuidance, uninstallDshHooks } from './dsh.js';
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
    expect(guard.command).toMatch(/'[^']+' guard evaluate claude preToolUse$/);
    expect(guard.command).toContain(stableNodeExecutable());
    expect(guard.async).toBeUndefined();
    expect(guard.timeout).toBe(10);
    expect(settings.hooks?.PostToolUse).toBeUndefined();

    installClaudeHooks({ ...options, projectDir }, 'trace');
    settings = readJson(guardResult.settingsPath);
    expect(firstHook(settings.hooks!, 'PreToolUse').command).toContain('guard evaluate');
    expect(firstHook(settings.hooks!, 'PostToolUse').command).toContain('ingest trace');
    expect(firstHook(settings.hooks!, 'Stop').command).toContain('ingest trace');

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
      /'[^']+' guard evaluate codex preToolUse$/,
    );
    expect(config.hooks?.PostToolUse).toBeUndefined();

    installCodexHooks({ ...options, projectDir }, 'trace');
    config = readJson(guardResult.hooksPath);
    expect(firstHook(config.hooks!, 'PreToolUse').command).toContain('guard evaluate');
    expect(firstHook(config.hooks!, 'PostToolUse').command).toContain('ingest trace');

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
    expect(guard.command).toMatch(/'[^']+' guard evaluate cursor preToolUse$/);
    expect(guard.timeout).toBe(10);
    expect(config.hooks?.stop).toBeUndefined();

    installCursorHooks({ ...options, projectDir }, 'trace');
    config = readJson(guardResult.hooksPath);
    expect(firstHook(config.hooks!, 'preToolUse').command).toContain('guard evaluate');
    expect(firstHook(config.hooks!, 'stop').command).toContain('ingest trace');

    uninstallCursorHooks({ projectDir }, 'guard');
    config = readJson(guardResult.hooksPath);
    expect(config.hooks?.preToolUse).toBeUndefined();
    expect(config.hooks?.stop).toBeDefined();

    uninstallCursorHooks({ projectDir }, 'trace');
    expect(readJson(guardResult.hooksPath).hooks).toBeUndefined();
  });

  it('removes legacy ingest-guard hooks without touching trace hooks', () => {
    const projectDir = tempDir();
    const settingsPath = path.join(projectDir, '.claude', 'settings.json');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'provon ingest guard claude preToolUse' }],
            },
          ],
          Stop: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'provon ingest trace claude stop' }],
            },
          ],
        },
      }),
    );

    uninstallClaudeHooks({ projectDir }, 'guard');
    const settings = readJson(settingsPath);
    expect(settings.hooks?.PreToolUse).toBeUndefined();
    expect(settings.hooks?.Stop).toBeDefined();
  });

  it('generates separate OpenCode guard and trace plugin files', () => {
    const projectDir = tempDir();
    const guard = installOpencodeHooks({ ...options, projectDir }, 'guard');
    const guardSource = fs.readFileSync(guard.pluginPath, 'utf8');
    expect(guard.pluginPath.endsWith('provon-guard.js')).toBe(true);
    expect(guardSource).toContain('"tool.execute.before"');
    expect(guardSource).toContain('"guard", "evaluate", "opencode", "preToolUse"');

    const trace = installOpencodeHooks({ ...options, projectDir }, 'trace');
    const traceSource = fs.readFileSync(trace.pluginPath, 'utf8');
    expect(trace.pluginPath.endsWith('provon-trace.js')).toBe(true);
    expect(traceSource).not.toContain('tool.execute.before');
    expect(traceSource).toContain('"ingest", "trace", "opencode"');
    expect(fs.existsSync(guard.pluginPath)).toBe(true);

    uninstallOpencodeHooks({ projectDir }, 'guard');
    expect(fs.existsSync(guard.pluginPath)).toBe(false);
    expect(fs.existsSync(trace.pluginPath)).toBe(true);
  });

  it('points dsh at the bundle and removes both retired plugins on uninstall', () => {
    const home = tempDir();
    const previous = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
      const profilePatch = path.join(home, 'profiles', 'default', 'cordis.patch.yml');
      fs.mkdirSync(path.dirname(profilePatch), { recursive: true });
      fs.writeFileSync(path.join(home, 'provon-guard-plugin.mjs'), '// PROVON_TRACE_HOOK\n');
      fs.writeFileSync(path.join(home, 'provon-trace-plugin.mjs'), '// PROVON_TRACE_HOOK\n');
      fs.writeFileSync(
        profilePatch,
        [
          '# >>> provon-guard hooks >>> (managed by `provon`; do not edit this block)',
          '- id: provon-guard-hooks',
          '  path: /x/provon-guard-plugin.mjs',
          '# <<< provon-guard hooks <<<',
          '# >>> provon-trace hooks >>> (managed by `provon`; do not edit this block)',
          '- id: provon-trace-hooks',
          '  path: /x/provon-trace-plugin.mjs',
          '# <<< provon-trace hooks <<<',
        ].join('\n'),
      );

      const guidance = dshBundleGuidance();
      expect(guidance.integration).toBe('@provon/dsh');
      expect(guidance.installCommand).toContain('dsh plugin');
      expect(guidance.legacyInstalled).toBe(true);

      // One cleanup pass removes both retired components regardless of which
      // component the uninstall command named.
      const result = uninstallDshHooks();
      expect(result.removed).toBeGreaterThan(0);
      expect(fs.existsSync(path.join(home, 'provon-guard-plugin.mjs'))).toBe(false);
      expect(fs.existsSync(path.join(home, 'provon-trace-plugin.mjs'))).toBe(false);
      const patch = fs.readFileSync(profilePatch, 'utf8');
      expect(patch).not.toContain('provon-guard-hooks');
      expect(patch).not.toContain('provon-trace-hooks');
    } finally {
      if (previous === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previous;
    }
  });

  it('generates separate Pi guard and trace extensions', () => {
    const projectDir = tempDir();
    const guard = installPiHooks({ ...options, projectDir }, 'guard');
    const guardSource = fs.readFileSync(guard.extensionPath, 'utf8');
    expect(guard.extensionPath.endsWith('provon-guard.ts')).toBe(true);
    expect(guardSource).toContain('pi.on("tool_call"');
    expect(guardSource).toContain('"guard", "evaluate", "pi", "preToolUse"');

    const trace = installPiHooks({ ...options, projectDir }, 'trace');
    const traceSource = fs.readFileSync(trace.extensionPath, 'utf8');
    expect(trace.extensionPath.endsWith('provon-trace.ts')).toBe(true);
    expect(traceSource).not.toContain('pi.on("tool_call"');
    expect(traceSource).toContain('"ingest", "trace", "pi"');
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
