import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_CATALOG, type AgentCatalogEntry } from '@provon/agent-catalog';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentDiscovery } from './agent-discovery.js';
import { findAgentCommand } from './local-executables.js';
import { indexMacApplications } from './mac-applications.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-discovery-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(os, 'platform').mockReturnValue('darwin');
  for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CODEBUDDY_CONFIG_DIR',
    'COPILOT_HOME',
    'DSH_HOME',
    'FACTORY_HOME',
    'HERMES_HOME',
    'KIMI_CODE_HOME',
    'MINIMAX_DATA_DIR',
    'MAVIS_DATA_DIR',
    'PI_CODING_AGENT_DIR',
    'QODER_CONFIG_DIR',
    'QWEN_HOME',
    'TRAE_HOME',
    'WORKBUDDY_CONFIG_DIR',
  ]) {
    vi.stubEnv(name, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

function write(file: string, contents: string, mode?: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { mode });
  return file;
}

describe('agent discovery catalog coverage', () => {
  it.each(AGENT_CATALOG)('distinguishes $id installation from a clean system', (entry) => {
    const { discovery, integration }: AgentCatalogEntry = entry;
    expect(
      createAgentDiscovery({
        scanApplications: () => new Map(),
        locateCommand: () => null,
      }).resolve(entry.target),
    ).toMatchObject({ presence: 'not-found', connectable: false });

    const app = discovery.macApplications.find(
      ({ compatibility }) => compatibility === 'supported',
    );
    const bundle = path.join(home, 'Fixture.app');
    if (integration === 'plugin' && app?.executablePaths?.[0]) {
      write(path.join(bundle, app.executablePaths[0]), 'fixture', 0o755);
    }
    const command = discovery.commands[0];
    const executable = command ? write(path.join(home, command.name), 'fixture', 0o755) : null;
    const detected = createAgentDiscovery({
      scanApplications: () => (app ? new Map([[app.bundleId, [bundle]]]) : new Map()),
      locateCommand: (candidate) => (candidate.name === command?.name ? executable : null),
    }).resolve(entry.target);
    expect(detected).toMatchObject({ presence: 'installed', connectable: true });
  });

  it('treats a CLI that does not identify an edition as compatible with every edition', () => {
    const discovered = createAgentDiscovery({
      scanApplications: () => new Map(),
      locateCommand: (command) => (command.name === 'trae' ? '/fake/trae' : null),
    }).resolve('trae');
    expect(discovered).toMatchObject({
      presence: 'installed',
      connectable: true,
      selectedEdition: null,
      cli: '/fake/trae',
      editions: [
        { edition: 'international', presence: 'installed', connectable: true },
        { edition: 'cn', presence: 'installed', connectable: true },
      ],
    });
  });

  it('finds the Codex CLI bundled in the desktop app without executing it', () => {
    const bundle = path.join(home, 'ChatGPT.app');
    const scanned = vi.fn(() => new Map([['com.openai.codex', [bundle]]]));
    const discover = () =>
      createAgentDiscovery({ scanApplications: scanned, locateCommand: () => null }).resolve(
        'codex',
      );
    expect(discover()).toMatchObject({
      presence: 'installed',
      connectable: false,
      cli: null,
    });
    const cli = write(
      path.join(bundle, 'Contents/Resources/codex-cli/bin/codex'),
      'fixture',
      0o755,
    );
    expect(discover()).toMatchObject({
      presence: 'installed',
      connectable: true,
      cli,
    });
    expect(
      createAgentDiscovery({ scanApplications: scanned, locateCommand: () => null }).resolve(
        'cursor',
      ).presence,
    ).toBe('not-found');
  });

  it('finds Claude Code managed by Claude Desktop under its versioned cache', () => {
    const older = write(
      path.join(
        home,
        'Library/Application Support/Claude/claude-code/2.1.330/aaa/claude.app/Contents/MacOS/claude',
      ),
      'fixture',
      0o755,
    );
    const newer = write(
      path.join(
        home,
        'Library/Application Support/Claude/claude-code/2.1.331/bbb/claude.app/Contents/MacOS/claude',
      ),
      'fixture',
      0o755,
    );
    fs.utimesSync(older, new Date(1_000_000), new Date(1_000_000));
    fs.utimesSync(newer, new Date(2_000_000), new Date(2_000_000));
    const entry = AGENT_CATALOG.find((candidate) => candidate.id === 'claude-code')!;
    expect(findAgentCommand(entry.discovery.commands[0]!, 'darwin', home, { PATH: '' })).toBe(
      newer,
    );
  });

  it('finds the embedded DSH CLI without executing it; a bundle without it is not connectable', () => {
    const bundle = path.join(home, 'Renamed Harness.app');
    const scanApplications = () => new Map([['com.deepseek.dsh', [bundle]]]);
    const discover = () =>
      createAgentDiscovery({ scanApplications, locateCommand: () => null }).resolve('dsh');
    expect(discover()).toMatchObject({ presence: 'installed', connectable: false, cli: null });
    const cli = write(
      path.join(bundle, 'Contents/Resources/runtime/cli/bin/dsh'),
      'fixture',
      0o755,
    );
    expect(discover()).toMatchObject({ presence: 'installed', connectable: true, cli });
  });

  it('does not mistake a leftover edition for the installed app and resolves a custom root', () => {
    const intl = 'com.workbuddy.workbuddy-ai';
    const cn = 'com.workbuddy.workbuddy';
    write(path.join(home, '.workbuddy', 'settings.json'), '{}');
    const applications = new Map<string, string[]>([[intl, [path.join(home, 'Workbench.app')]]]);
    const discover = () =>
      createAgentDiscovery({
        scanApplications: () => applications,
        locateCommand: () => null,
      }).resolve('workbuddy');
    expect(discover()).toMatchObject({
      presence: 'installed',
      connectable: true,
      selectedEdition: 'international',
      editions: [
        { edition: 'cn', presence: 'config-only', connectable: false },
        { edition: 'international', presence: 'installed', connectable: true },
      ],
    });
    applications.set(cn, [path.join(home, 'Other.app')]);
    expect(discover().selectedEdition).toBeNull();
    const custom = path.join(home, 'custom');
    vi.stubEnv('WORKBUDDY_CONFIG_DIR', custom);
    const selected = discover().selectedEdition;
    expect(selected).toMatch(/^custom-[a-f0-9]{16}$/);
    expect(discover()).toMatchObject({
      selectedEdition: selected,
      editions: [
        { edition: selected, configDir: custom, connectable: true },
        { edition: 'cn', connectable: false },
        { edition: 'international', connectable: false },
      ],
    });
    vi.stubEnv('WORKBUDDY_CONFIG_DIR', path.join(home, 'other-custom'));
    expect(discover().selectedEdition).not.toBe(selected);
  });
});

describe('filesystem evidence', () => {
  it('finds a CLI installed outside a Finder PATH and ignores a directory named after another CLI', () => {
    const bin = path.join(home, '.local', 'bin');
    const cli = write(path.join(bin, 'agy'), 'fixture', 0o755);
    fs.mkdirSync(path.join(bin, 'codex'));
    expect(findAgentCommand({ name: 'agy' }, 'darwin', home, { PATH: '/usr/bin:/bin' })).toBe(cli);
    expect(findAgentCommand({ name: 'codex' }, 'darwin', home, { PATH: bin })).not.toBe(
      path.join(bin, 'codex'),
    );
  });

  it('uses the bundle ID in renamed and nested apps and rejects incomplete bundles', () => {
    const applications = path.join(home, 'Applications');
    const real = path.join(applications, 'Dev tools', 'Renamed.app');
    const empty = path.join(applications, 'WorkBuddy AI.app');
    const bogus = path.join(applications, 'Antigravity.app');
    const id = 'com.workbuddy.workbuddy-ai';
    const manifest = { CFBundleIdentifier: id, CFBundleExecutable: 'Launcher' };
    write(path.join(real, 'Contents', 'Info.plist'), JSON.stringify(manifest));
    write(path.join(real, 'Contents', 'MacOS', 'Launcher'), 'fixture', 0o755);
    write(path.join(empty, 'Contents', 'Info.plist'), JSON.stringify(manifest));
    write(
      path.join(bogus, 'Contents', 'Info.plist'),
      JSON.stringify({ ...manifest, CFBundleIdentifier: 'unrelated.app' }),
    );
    write(path.join(bogus, 'Contents', 'MacOS', 'Launcher'), 'fixture', 0o755);
    const result = indexMacApplications(new Set([id, 'com.google.antigravity']), [applications], {
      spotlight: false,
      readManifest: (file) => JSON.parse(fs.readFileSync(file, 'utf8')),
    });
    expect([...result]).toEqual([[id, [fs.realpathSync(real)]]]);
  });
});
