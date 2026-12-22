import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cliRunner, ensureShellPath } from './cli-launcher.js';

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function home(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'provon-desktop-shell-'));
  roots.push(root);
  return root;
}

describe('ensureShellPath', () => {
  it('writes a zsh PATH line once, honoring ZDOTDIR', async () => {
    const root = await home();
    const env = { HOME: root, SHELL: '/bin/zsh', ZDOTDIR: join(root, 'zdot') };
    await ensureShellPath('/opt/provon/bin', env);
    await ensureShellPath('/opt/provon/bin', env);
    const content = await readFile(join(root, 'zdot', '.zshrc'), 'utf8');
    expect(content.match(/export PATH="\/opt\/provon\/bin:\$PATH"/g)).toHaveLength(1);
  });

  it('uses fish_add_path for fish shells', async () => {
    const root = await home();
    await ensureShellPath('/opt/provon/bin', { HOME: root, SHELL: '/opt/homebrew/bin/fish' });
    const content = await readFile(join(root, '.config', 'fish', 'config.fish'), 'utf8');
    expect(content).toContain("fish_add_path '/opt/provon/bin'");
  });

  it('writes to the bash login file that will actually be read', async () => {
    const root = await home();
    await writeFile(join(root, '.bash_profile'), '# profile\n', 'utf8');
    await ensureShellPath('/opt/provon/bin', { HOME: root, SHELL: '/bin/bash' });
    expect(await readFile(join(root, '.bash_profile'), 'utf8')).toContain(
      'export PATH="/opt/provon/bin:$PATH"',
    );
    await expect(readFile(join(root, '.bashrc'), 'utf8')).rejects.toThrow();

    const fresh = await home();
    await ensureShellPath('/opt/provon/bin', { HOME: fresh, SHELL: '/bin/bash' });
    expect(await readFile(join(fresh, '.profile'), 'utf8')).toContain(
      'export PATH="/opt/provon/bin:$PATH"',
    );
  });

  it('skips updates when disabled by environment', async () => {
    const root = await home();
    await ensureShellPath('/opt/provon/bin', {
      HOME: root,
      SHELL: '/bin/zsh',
      PROVON_DESKTOP_SKIP_SHELL_PATH: '1',
    });
    await expect(readFile(join(root, '.zshrc'), 'utf8')).rejects.toThrow();
  });
});

async function fakeLauncher(script: string): Promise<string> {
  const root = await home();
  const launcher = join(root, 'provon');
  await writeFile(launcher, `#!/bin/sh\n${script}\n`, 'utf8');
  await chmod(launcher, 0o755);
  return launcher;
}

describe('cliRunner', () => {
  it('reports the message from a CLI JSON failure envelope', async () => {
    const launcher = await fakeLauncher(`cat >&2 <<'JSON'
{
  "ok": false,
  "error": {
    "code": "plugin.dsh.profile_required",
    "message": "Multiple dsh profiles exist (desktop, web). Re-run with --dsh-profile <name>.",
    "retryable": false,
    "details": {}
  }
}
JSON
exit 6`);

    await expect(
      cliRunner(launcher)(['plugin', 'install', 'dsh', '--dsh-profile', 'web']),
    ).rejects.toThrow(
      'The CLI could not complete "plugin install": Multiple dsh profiles exist (desktop, web). Re-run with --dsh-profile <name>.',
    );
  });

  it('falls back to the last stderr line for plain-text failures', async () => {
    const launcher = await fakeLauncher(`echo 'first line' >&2
echo 'final failure reason.' >&2
exit 1`);

    await expect(cliRunner(launcher)(['hook', 'status'])).rejects.toThrow(
      'The CLI could not complete "hook status": final failure reason.',
    );
  });

  it('returns the parsed success data', async () => {
    const launcher = await fakeLauncher(`printf '{"ok":true,"data":{"value":1}}'`);

    await expect(cliRunner(launcher)(['plugin', 'status', 'dsh'])).resolves.toEqual({ value: 1 });
  });
});
