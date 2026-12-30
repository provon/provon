import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  hookLauncher,
  isComponentCommand,
  isGitTracked,
  isProvonGuardCommand,
  isProvonOwnedCommand,
  isProvonTraceCommand,
  stableNodeExecutable,
  writeJsonAndTouch,
} from './merge.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('hook command ownership', () => {
  it('does not claim retired command shapes as current hooks', () => {
    expect(isProvonGuardCommand('provon guard evaluate claude preToolUse')).toBe(false);
    expect(isProvonTraceCommand('provon ingest trace claude postToolUse')).toBe(false);
    expect(isProvonOwnedCommand('provon ingest guard claude preToolUse')).toBe(false);
  });

  it('recognizes the self-contained absolute node + bin.js launcher', () => {
    const guard =
      'PATH="/opt/node/bin:$PATH" PROVON_TRACE_CONFIG=\'{"project_id":"p"}\' ' +
      "'/opt/node/bin/node' '/opt/provon/cli/dist/bin.js' hook invoke dsh preToolUse";
    const trace =
      "PATH=\"/opt/node/bin:$PATH\" '/opt/node/bin/node' '/opt/provon/cli/dist/bin.js' hook invoke pi stop";
    expect(isProvonGuardCommand(guard)).toBe(true);
    expect(isProvonTraceCommand(trace)).toBe(true);
    expect(isProvonOwnedCommand(guard)).toBe(true);
    expect(isProvonOwnedCommand(trace)).toBe(true);
  });

  it('recognizes the current unified hook invoke entry and its phase', () => {
    const decision =
      "PATH=\"/opt/node/bin:$PATH\" '/opt/node/bin/node' '/opt/provon/cli/dist/bin.js' hook invoke claude preToolUse";
    const evidence =
      "PATH=\"/opt/node/bin:$PATH\" '/opt/node/bin/node' '/opt/provon/cli/dist/bin.js' hook invoke claude postToolUse";
    expect(isProvonGuardCommand(decision)).toBe(true);
    expect(isProvonTraceCommand(decision)).toBe(false);
    expect(isProvonTraceCommand(evidence)).toBe(true);
    expect(isProvonGuardCommand(evidence)).toBe(false);
    expect(isProvonOwnedCommand(decision)).toBe(true);
    expect(isProvonOwnedCommand(evidence)).toBe(true);
  });

  it('does not claim unrelated commands', () => {
    expect(isProvonGuardCommand('npm test')).toBe(false);
    expect(isProvonTraceCommand('node /opt/other/dist/bin.js build')).toBe(false);
  });

  it('resolves quoted source aliases without assigning another target’s hook', () => {
    const command = `provon hook invoke 'claude-code' 'preToolUse'`;
    expect(isComponentCommand('guard', 'claude')(command)).toBe(true);
    expect(isComponentCommand('guard', 'qoder')(command)).toBe(false);
    expect(isComponentCommand('trace', 'claude')(command)).toBe(false);
  });

  it('builds an absolute launcher from the stable node and entry', () => {
    const launcher = hookLauncher();
    expect(launcher).toContain(stableNodeExecutable());
    expect(launcher).toContain(path.resolve(process.argv[1] ?? ''));
  });

  it('uses the configured desktop shim launcher instead of node + entry', () => {
    const previous = process.env.PROVON_HOOK_LAUNCHER;
    process.env.PROVON_HOOK_LAUNCHER = '/Users/test-user/.provon/bin/provon';
    try {
      expect(hookLauncher()).toBe("'/Users/test-user/.provon/bin/provon'");
    } finally {
      if (previous === undefined) delete process.env.PROVON_HOOK_LAUNCHER;
      else process.env.PROVON_HOOK_LAUNCHER = previous;
    }
  });

  it('prefers the upgrade-stable Homebrew symlink over a versioned Cellar path', () => {
    const versioned = '/opt/homebrew/Cellar/node@22/22.23.5_3/bin/node';
    // On this machine the stable symlink exists; elsewhere the helper falls
    // back to the concrete path rather than inventing a missing binary.
    const resolved = stableNodeExecutable(versioned);
    if (existsSync('/opt/homebrew/bin/node')) {
      expect(resolved).toBe('/opt/homebrew/bin/node');
    } else {
      expect(resolved).toBe(versioned);
    }
  });
});

describe('writeJsonAndTouch', () => {
  it('backs up an unparseable config instead of destroying it', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'provon-corrupt-'));
    dirs.push(root);
    const file = path.join(root, 'settings.json');
    const corrupt = '{ "model": "keep-me", broken,,,';
    writeFileSync(file, corrupt);

    const backup = writeJsonAndTouch(file, { hooks: {} });

    expect(backup).toBeTruthy();
    expect(readFileSync(backup!, 'utf8')).toBe(corrupt);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ hooks: {} });
    expect(statSync(backup!).mode & 0o777).toBe(0o600);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('does not back up a valid file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'provon-valid-'));
    dirs.push(root);
    const file = path.join(root, 'settings.json');
    writeFileSync(file, JSON.stringify({ model: 'x' }));

    expect(writeJsonAndTouch(file, { model: 'y' })).toBeNull();
  });

  it('writes new configs owner-only and tightens existing files', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'provon-private-'));
    dirs.push(root);
    const fresh = path.join(root, 'nested', 'settings.json');
    writeJsonAndTouch(fresh, { hooks: {} });
    expect(statSync(fresh).mode & 0o777).toBe(0o600);

    const existing = path.join(root, 'existing.json');
    writeFileSync(existing, JSON.stringify({ model: 'x' }), { mode: 0o644 });
    chmodSync(existing, 0o644);
    writeJsonAndTouch(existing, { model: 'y' });
    expect(statSync(existing).mode & 0o777).toBe(0o600);
  });
});

describe('isGitTracked', () => {
  it('reports a tracked file and false for an untracked one', () => {
    let gitAvailable = true;
    try {
      execFileSync('git', ['--version'], { stdio: 'ignore' });
    } catch {
      gitAvailable = false;
    }
    if (!gitAvailable) return;

    const root = mkdtempSync(path.join(tmpdir(), 'provon-git-tracked-'));
    dirs.push(root);
    execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: root,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root, stdio: 'ignore' });

    const tracked = path.join(root, '.claude', 'settings.json');
    mkdirSync(path.dirname(tracked), { recursive: true });
    writeFileSync(tracked, '{}');
    execFileSync('git', ['add', '.claude/settings.json'], { cwd: root, stdio: 'ignore' });

    expect(isGitTracked(root, tracked)).toBe(true);
    expect(isGitTracked(root, path.join(root, '.claude', 'untracked.json'))).toBe(false);
  });

  it('returns false outside a git repository', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'provon-no-git-'));
    dirs.push(root);
    const file = path.join(root, 'settings.json');
    writeFileSync(file, '{}');
    expect(isGitTracked(root, file)).toBe(false);
  });
});
