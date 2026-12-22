import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearDesktopCredentials,
  connectAgents,
  disconnectAgents,
  listConnections,
  listDesktopManagedAgents,
  listLocalAgentConnections,
  type ConnectionDeps,
  type HookAgentStatus,
} from './agent-connections.js';
import { ConnectionStateStore } from './connection-state.js';

interface KeyRecord {
  id: string;
  projectId: string;
  name: string;
  secretKey: string;
}

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface DshProfileFixture {
  profile: string;
  installed: boolean;
  projectId: string | null;
  apiOrigin: string | null;
  keyConfigured: boolean;
  configPath: string;
  manifestPath: string;
  lockfilePath: string;
}

async function fixture(
  options: {
    failOn?: (call: { args: string[]; env?: Record<string, string> }) => boolean;
    failAfterFirstHook?: boolean;
    signedOut?: boolean;
    dshProfiles?: string[];
    dshInstalled?: string[];
    invalidCreatedKey?: boolean;
  } = {},
) {
  let failOn = options.failOn;
  const root = await mkdtemp(join(tmpdir(), 'provon-desktop-agents-'));
  roots.push(root);
  const claudePath = join(root, 'claude-settings.json');
  const codexPath = join(root, 'codex-hooks.json');
  const codexTrustPath = join(root, 'config.toml');
  const cliConfigPath = join(root, 'cloud-cli', 'config.json');
  const stateStore = new ConnectionStateStore(join(root, 'agent-connections.json'));
  const dshProfiles = new Map<string, DshProfileFixture>();
  for (const profile of options.dshProfiles ?? []) {
    const dir = join(root, 'dsh', 'profiles', profile);
    await mkdir(dir, { recursive: true });
    const installed = options.dshInstalled?.includes(profile) ?? false;
    const entry: DshProfileFixture = {
      profile,
      installed,
      projectId: installed ? 'p1' : null,
      apiOrigin: installed ? 'https://api.provon.test' : null,
      keyConfigured: installed,
      configPath: join(dir, 'cordis.patch.yml'),
      manifestPath: join(dir, 'package.json'),
      lockfilePath: join(dir, 'pnpm-lock.yaml'),
    };
    await writeFile(
      entry.manifestPath,
      JSON.stringify({
        dsh: {
          profile: {
            bundles: installed
              ? ['@deepseek-ai/dsh-base', '@provon/dsh']
              : ['@deepseek-ai/dsh-base'],
          },
        },
      }),
    );
    await writeFile(entry.lockfilePath, 'lockfileVersion: 9.0\n');
    await writeFile(
      entry.configPath,
      installed
        ? '- id: provon\n  config:\n    apiKey: sk_existing\n    apiOrigin: https://api.provon.test\n    projectId: p1\n'
        : '[]\n',
    );
    dshProfiles.set(profile, entry);
  }

  const files = new Map<string, string>();
  const detected = new Set(['claude-code', 'codex']);
  const keys = new Map<string, KeyRecord>();
  const revoked: string[] = [];
  let creations = 0;
  let nextKey = 1;
  const calls: string[][] = [];

  const dshStatus = () => {
    const profiles = [...dshProfiles.values()].sort((a, b) => a.profile.localeCompare(b.profile));
    const names = profiles.map((entry) => entry.profile);
    const selectedProfile = names.length === 1 ? names[0]! : null;
    const selected = selectedProfile
      ? profiles.find((entry) => entry.profile === selectedProfile)
      : undefined;
    return {
      detected: profiles.length > 0,
      cliAvailable: profiles.length > 0,
      profiles: names,
      selectedProfile,
      bundleInstalled: selected?.installed ?? false,
      keyConfigured: selected?.keyConfigured ?? false,
      apiOrigin: selected?.apiOrigin ?? null,
      projectId: selected?.projectId ?? null,
      mode: selected?.installed ? 'protect' : null,
      guardFailMode: null,
      profileStatuses: profiles.map((entry) => ({
        profile: entry.profile,
        bundleInstalled: entry.installed,
        keyConfigured: entry.keyConfigured,
        apiOrigin: entry.apiOrigin,
        projectId: entry.projectId,
        mode: entry.installed ? 'protect' : null,
        guardFailMode: null,
        configPath: entry.configPath,
        manifestPath: entry.manifestPath,
        lockfilePath: entry.lockfilePath,
      })),
    };
  };

  const api = async (path: string, init?: RequestInit): Promise<Response> => {
    if (path === '/v1/workspace') {
      if (options.signedOut) return new Response('{"error":"unauthorized"}', { status: 401 });
      return Response.json({
        organizations: [{ id: 'org1', slug: 'org', name: 'Org', kind: 'standard', role: 'OWNER' }],
        projects: [
          { id: 'p1', slug: 'alpha', name: 'Alpha', organizationId: 'org1', role: 'OWNER' },
          { id: 'p2', slug: 'beta', name: 'Beta', organizationId: 'org1', role: 'OWNER' },
        ],
      });
    }
    const listMatch = /^\/v1\/projects\/([^/]+)\/api-keys$/.exec(path);
    if (listMatch) {
      const projectId = decodeURIComponent(listMatch[1]!);
      if (init?.method === 'POST') {
        creations += 1;
        const id = `key_${nextKey++}`;
        const body = JSON.parse(String(init.body)) as { name?: string };
        const record: KeyRecord = {
          id,
          projectId,
          name: body.name ?? 'Desktop Agent Hooks',
          secretKey: `secret_${id}`,
        };
        keys.set(id, record);
        if (options.invalidCreatedKey) {
          return Response.json({ id, projectId, name: record.name });
        }
        return Response.json(record, { status: 201 });
      }
      return Response.json({
        project: { id: projectId, organizationId: 'org1', name: projectId, role: 'OWNER' },
        apiKeys: [...keys.values()].filter((key) => key.projectId === projectId),
      });
    }
    const deleteMatch = /^\/v1\/projects\/([^/]+)\/api-keys\/([^/]+)$/.exec(path);
    if (deleteMatch && init?.method === 'DELETE') {
      const id = decodeURIComponent(deleteMatch[2]!);
      keys.delete(id);
      revoked.push(id);
      return Response.json({ ok: true });
    }
    return new Response('{}', { status: 404 });
  };

  const statusAgents = (): HookAgentStatus[] =>
    [
      ['claude-code', claudePath],
      ['codex', codexPath],
    ].map(([agent, path]) => {
      let binding: { projectId: string; apiUrl: string | null } | null = null;
      if (existsSync(path!)) {
        const parsed = JSON.parse(readFileSync(path!, 'utf8')) as {
          projectId?: string;
          apiUrl?: string | null;
        };
        if (parsed.projectId)
          binding = { projectId: parsed.projectId, apiUrl: parsed.apiUrl ?? null };
      }
      return {
        agent: agent!,
        detected: detected.has(agent!),
        guard: { installed: existsSync(path!), path: path! },
        trace: { installed: existsSync(path!), path: path! },
        binding,
      };
    });

  const cli = async <T>(args: string[], env: Record<string, string> = {}): Promise<T> => {
    calls.push(args);
    if (failOn?.({ args, env })) throw new Error('simulated CLI failure');
    if (args[0] === 'plugin' && args[1] === 'status' && args[2] === 'dsh') {
      return { dsh: dshStatus() } as T;
    }
    if (args[0] === 'plugin' && args[1] === 'install' && args[2] === 'dsh') {
      let profile = args.includes('--dsh-profile')
        ? (args[args.indexOf('--dsh-profile') + 1] ?? '')
        : '';
      if (!profile) {
        if (dshProfiles.size === 1) profile = [...dshProfiles.keys()][0]!;
        else if (dshProfiles.size > 1) throw new Error('Multiple dsh profiles exist');
        else profile = 'default';
      }
      const dir = join(root, 'dsh', 'profiles', profile);
      await mkdir(dir, { recursive: true });
      const entry: DshProfileFixture = {
        profile,
        installed: true,
        projectId: env['PROVON_PROJECT_ID'] ?? null,
        apiOrigin: env['PROVON_API_URL'] ?? null,
        keyConfigured: Boolean(env['PROVON_API_KEY']),
        configPath: join(dir, 'cordis.patch.yml'),
        manifestPath: join(dir, 'package.json'),
        lockfilePath: join(dir, 'pnpm-lock.yaml'),
      };
      await writeFile(
        entry.configPath,
        `- id: provon\n  config:\n    apiKey: ${env['PROVON_API_KEY']}\n    apiOrigin: ${entry.apiOrigin}\n    projectId: ${entry.projectId}\n`,
      );
      await writeFile(
        entry.manifestPath,
        JSON.stringify({
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@provon/dsh'] } },
        }),
      );
      await writeFile(entry.lockfilePath, 'lockfileVersion: 9.0\n');
      dshProfiles.set(profile, entry);
      return {
        profile,
        profiles: [...dshProfiles.keys()].sort(),
        installed: true,
        verified: true,
        configPath: entry.configPath,
        keyConfigured: entry.keyConfigured,
        backup: null,
        outputTail: '',
        warnings: [],
      } as T;
    }
    if (args[0] === 'plugin' && args[1] === 'uninstall' && args[2] === 'dsh') {
      let profile = args.includes('--dsh-profile')
        ? (args[args.indexOf('--dsh-profile') + 1] ?? '')
        : '';
      if (!profile) {
        if (dshProfiles.size === 1) profile = [...dshProfiles.keys()][0]!;
        else throw new Error('Multiple dsh profiles exist');
      }
      const entry = dshProfiles.get(profile);
      if (entry) {
        entry.installed = false;
        entry.projectId = null;
        entry.apiOrigin = null;
        entry.keyConfigured = false;
        await writeFile(entry.configPath, '[]\n');
        await writeFile(
          entry.manifestPath,
          JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }),
        );
      }
      return { profile, removedFromDsh: true, outputTail: '' } as T;
    }
    if (args[0] === 'hook' && args[1] === 'status') {
      return { agents: statusAgents() } as T;
    }
    if (args[0] === 'hook' && args[1] === 'install') {
      const agents = (args[args.indexOf('--agent') + 1] ?? '').split(',').filter(Boolean);
      for (const [index, agent] of agents.entries()) {
        const path = agent === 'claude-code' ? claudePath : codexPath;
        const content = JSON.stringify({
          projectId: env['PROVON_PROJECT_ID'],
          apiKey: env['PROVON_API_KEY'],
          apiUrl: env['PROVON_API_URL'] ?? null,
        });
        files.set(path, content);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content);
        if (agent === 'codex') {
          await writeFile(codexTrustPath, `trusted:${env['PROVON_PROJECT_ID'] ?? ''}\n`);
        }
        if (options.failAfterFirstHook && index === 0)
          throw new Error('partial hook install failure');
      }
      return { installed: agents.flatMap(() => [{}, {}]), skipped: [] } as T;
    }
    if (args[0] === 'hook' && args[1] === 'uninstall') {
      const agents = (args[args.indexOf('--agent') + 1] ?? '').split(',').filter(Boolean);
      for (const agent of agents) {
        const path = agent === 'claude-code' ? claudePath : codexPath;
        files.delete(path);
        await rm(path, { force: true });
        if (agent === 'codex') await rm(codexTrustPath, { force: true });
      }
      return { results: [], totalRemoved: agents.length } as T;
    }
    if (args[0] === 'auth' && args[1] === 'token' && args[2] === 'set') {
      const projectId = args[args.indexOf('--project') + 1] ?? '';
      await mkdir(join(root, 'cloud-cli'), { recursive: true });
      await writeFile(
        cliConfigPath,
        JSON.stringify({
          version: 3,
          activeProfile: 'default',
          profiles: {
            default: {
              apiUrl: env['PROVON_API_URL'],
              projectId,
              credential: { type: 'project_api_key', apiKey: env['PROVON_API_KEY'] },
            },
          },
        }),
      );
      return { profile: 'default' } as T;
    }
    if (args[0] === 'auth' && args[1] === 'logout') {
      await rm(cliConfigPath, { force: true });
      return { removed: true } as T;
    }
    throw new Error(`unexpected CLI call: ${args.join(' ')}`);
  };

  const deps: ConnectionDeps = {
    api,
    cli,
    stateStore,
    cliConfigPath,
    apiOrigin: 'https://api.provon.test',
    hostname: 'test-mac',
  };

  return {
    deps,
    root,
    claudePath,
    codexPath,
    codexTrustPath,
    cliConfigPath,
    keys,
    revoked,
    calls,
    files,
    dshProfiles,
    get creations() {
      return creations;
    },
    setFailOn(next: typeof failOn) {
      failOn = next;
    },
  };
}

describe('agent connections', () => {
  it('revokes a newly created key when the API returns an invalid payload', async () => {
    const f = await fixture({ invalidCreatedKey: true });

    await expect(
      connectAgents(f.deps, { projectRef: 'beta', agents: ['claude-code'] }),
    ).rejects.toThrow('Provon returned an invalid project key.');

    expect(f.keys.size).toBe(0);
    expect(f.revoked).toEqual(['key_1']);
  });

  it('connects selected agents, reuses keys, and keeps per-agent bindings', async () => {
    const f = await fixture();
    const first = await connectAgents(f.deps, {
      projectRef: 'beta',
      agents: ['claude-code', 'codex'],
    });
    expect(f.creations).toBe(1);
    expect(first.project).toMatchObject({ id: 'p2', name: 'Beta', organizationName: 'Org' });
    expect(first.agents).toEqual([
      expect.objectContaining({ agent: 'claude-code', installed: true, projectId: 'p2' }),
      expect.objectContaining({ agent: 'codex', installed: true, projectId: 'p2' }),
      expect.objectContaining({
        agent: 'deepseek-harness',
        detected: false,
        installed: false,
        profiles: [],
      }),
    ]);
    expect(JSON.parse(await readFile(f.claudePath, 'utf8'))).toMatchObject({ projectId: 'p2' });
    expect(JSON.parse(await readFile(f.codexPath, 'utf8'))).toMatchObject({ projectId: 'p2' });
    expect(JSON.parse(await readFile(f.cliConfigPath, 'utf8')).profiles.default.projectId).toBe(
      'p2',
    );
    expect((await f.deps.stateStore.read()).agents.sort()).toEqual(['claude-code', 'codex']);

    const again = await connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code'] });
    expect(f.creations).toBe(1);
    expect(again.agents.find((agent) => agent.agent === 'claude-code')?.projectId).toBe('p2');
  });

  it('keeps the old key while another agent still reports to that project', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code', 'codex'] });
    const oldKey = [...f.keys.values()].find((key) => key.projectId === 'p2')!;

    const switched = await connectAgents(f.deps, { projectRef: 'p1', agents: ['claude-code'] });
    expect(switched.agents.find((agent) => agent.agent === 'claude-code')?.projectId).toBe('p1');
    expect(switched.agents.find((agent) => agent.agent === 'codex')?.projectId).toBe('p2');
    expect(f.keys.has(oldKey.id)).toBe(true);

    const allOnAlpha = await connectAgents(f.deps, { projectRef: 'p1', agents: ['codex'] });
    expect(
      allOnAlpha.agents
        .filter((agent) => agent.agent !== 'deepseek-harness')
        .every((agent) => agent.projectId === 'p1'),
    ).toBe(true);
    expect(f.keys.has(oldKey.id)).toBe(false);
    expect(f.revoked).toContain(oldKey.id);
  });

  it('rolls back local files and the new key when the profile write fails', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p1', agents: ['claude-code', 'codex'] });
    const alphaKey = [...f.keys.values()].find((key) => key.projectId === 'p1')!;
    const claudeBefore = await readFile(f.claudePath, 'utf8');
    const codexBefore = await readFile(f.codexPath, 'utf8');
    const configBefore = await readFile(f.cliConfigPath, 'utf8');
    const stateBefore = await readFile(f.deps.stateStore.filePath, 'utf8');

    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code'] }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(await readFile(f.claudePath, 'utf8')).toBe(claudeBefore);
    expect(await readFile(f.codexPath, 'utf8')).toBe(codexBefore);
    expect(await readFile(f.cliConfigPath, 'utf8')).toBe(configBefore);
    expect(await readFile(f.deps.stateStore.filePath, 'utf8')).toBe(stateBefore);
    expect(f.keys.has(alphaKey.id)).toBe(true);
    expect([...f.keys.values()].filter((key) => key.projectId === 'p2')).toHaveLength(0);
    expect(f.revoked).toHaveLength(1);

    const after = await listConnections(f.deps, 'alpha');
    expect(
      after.agents
        .filter((agent) => agent.agent !== 'deepseek-harness')
        .every((agent) => agent.projectId === 'p1'),
    ).toBe(true);
  });

  it('restores files when hook install fails partway through', async () => {
    const f = await fixture({ failAfterFirstHook: true });
    await expect(
      connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code', 'codex'] }),
    ).rejects.toThrow(/partial hook install failure/);
    expect(existsSync(f.claudePath)).toBe(false);
    expect(existsSync(f.codexPath)).toBe(false);
    expect(f.keys.size).toBe(0);
    expect(f.revoked.length).toBe(1);
  });

  it('disconnects per agent, clears the profile, and revokes unreferenced keys', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code', 'codex'] });
    const key = [...f.keys.values()][0]!;

    const afterOne = await disconnectAgents(f.deps, { agents: ['claude-code'] });
    expect(afterOne.agents.find((agent) => agent.agent === 'claude-code')?.installed).toBe(false);
    expect(afterOne.agents.find((agent) => agent.agent === 'codex')?.installed).toBe(true);
    expect(f.keys.has(key.id)).toBe(true);
    expect(JSON.parse(await readFile(f.cliConfigPath, 'utf8')).profiles.default.projectId).toBe(
      'p2',
    );

    const afterAll = await disconnectAgents(f.deps, { agents: ['codex'], projectRef: 'beta' });
    expect(afterAll.agents.every((agent) => !agent.installed)).toBe(true);
    expect(afterAll.project).toMatchObject({ id: 'p2', name: 'Beta' });
    expect(f.keys.has(key.id)).toBe(false);
    expect(f.revoked).toContain(key.id);
    await expect(readFile(f.cliConfigPath, 'utf8')).rejects.toThrow();
  });

  it('clears the CLI profile and tracked device keys after disconnecting managed agents', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code'] });
    const key = [...f.keys.values()][0]!;
    expect(await listDesktopManagedAgents(f.deps)).toEqual(['claude-code']);

    await disconnectAgents(f.deps, { agents: ['claude-code'] });
    await clearDesktopCredentials(f.deps);

    expect(f.keys.size).toBe(0);
    expect(f.revoked).toContain(key.id);
    await expect(readFile(f.cliConfigPath, 'utf8')).rejects.toThrow();
    expect((await f.deps.stateStore.read()).keys).toEqual({});
    expect((await f.deps.stateStore.read()).agents).toEqual([]);
  });

  it('keeps device keys still referenced by terminal-installed hooks on sign out', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code'] });
    const key = [...f.keys.values()][0]!;
    await writeFile(f.codexPath, JSON.stringify({ projectId: 'p2', apiUrl: null }));

    await disconnectAgents(f.deps, { agents: ['claude-code'] });
    await clearDesktopCredentials(f.deps);

    expect(f.keys.has(key.id)).toBe(true);
    expect(f.revoked).not.toContain(key.id);
    expect(existsSync(f.codexPath)).toBe(true);
    const state = await f.deps.stateStore.read();
    expect(state.agents).toEqual([]);
    expect(state.keys.p2).toEqual({
      keyId: key.id,
      secret: key.secretKey,
      name: 'Desktop Agent Hooks (test-mac)',
    });
    await expect(readFile(f.cliConfigPath, 'utf8')).rejects.toThrow();
  });

  it('restores the Codex trust config when a switch fails', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p1', agents: ['codex'] });
    const trustedBefore = await readFile(f.codexTrustPath, 'utf8');
    expect(trustedBefore).toContain('p1');

    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(connectAgents(f.deps, { projectRef: 'p2', agents: ['codex'] })).rejects.toThrow(
      /previous connection was kept/,
    );

    expect(await readFile(f.codexTrustPath, 'utf8')).toBe(trustedBefore);
    expect(await readFile(f.codexPath, 'utf8')).toContain('"projectId":"p1"');
  });

  it('keeps an already installed DeepSeek Harness profile when a switch fails', async () => {
    const f = await fixture({ dshProfiles: ['web'], dshInstalled: ['web'] });
    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, {
        projectRef: 'p2',
        agents: ['deepseek-harness'],
        profiles: { 'deepseek-harness': 'web' },
      }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(f.calls).not.toContainEqual(['plugin', 'uninstall', 'dsh', '--dsh-profile', 'web']);
    expect(f.dshProfiles.get('web')?.installed).toBe(true);
    expect(await readFile(f.dshProfiles.get('web')!.configPath, 'utf8')).toContain('projectId: p1');
    expect(f.keys.size).toBe(0);
  });

  it('reinstalls a DeepSeek Harness profile when a disconnect rollback runs', async () => {
    const f = await fixture({ dshProfiles: ['web'], dshInstalled: ['web'] });
    await connectAgents(f.deps, {
      projectRef: 'p2',
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'web' },
    });
    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'logout');
    await expect(
      disconnectAgents(f.deps, {
        agents: ['deepseek-harness'],
        profiles: { 'deepseek-harness': 'web' },
      }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(f.dshProfiles.get('web')?.installed).toBe(true);
    expect(await readFile(f.dshProfiles.get('web')!.configPath, 'utf8')).toContain('projectId: p2');
    expect(await readFile(f.dshProfiles.get('web')!.configPath, 'utf8')).toContain(
      'apiKey: secret_key_1',
    );
    expect((await f.deps.stateStore.read()).agents).toEqual(['deepseek-harness']);
    expect(f.keys.size).toBe(1);
  });

  it('reports a signed-out workspace without surfacing a raw API error', async () => {
    const f = await fixture({ signedOut: true });
    const view = await listConnections(f.deps, 'alpha');
    expect(view.signedOut).toBe(true);
    expect(view.project).toBeNull();
    expect(view.workspaceError).toBeNull();
    await expect(
      connectAgents(f.deps, { projectRef: 'alpha', agents: ['claude-code'] }),
    ).rejects.toThrow('Sign in to Provon to connect agents.');
  });

  it('tracks only desktop-installed agents for sign-out cleanup', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { projectRef: 'p2', agents: ['claude-code'] });
    // Hooks installed from a terminal are present on disk but not owned by the app.
    await writeFile(f.codexPath, JSON.stringify({ projectId: 'p1', apiUrl: null }));
    expect(await listDesktopManagedAgents(f.deps)).toEqual(['claude-code']);
    expect((await f.deps.stateStore.read()).agents).toEqual(['claude-code']);

    await disconnectAgents(f.deps, { agents: ['claude-code'] });
    expect((await f.deps.stateStore.read()).agents).toEqual([]);
    expect(await listDesktopManagedAgents(f.deps)).toEqual([]);
    expect(existsSync(f.codexPath)).toBe(true);
  });

  it('lists DeepSeek Harness profiles and connects through the plugin surface', async () => {
    const f = await fixture({ dshProfiles: ['desktop', 'web'], dshInstalled: ['web'] });
    const listed = await listConnections(f.deps, 'alpha');
    const dsh = listed.agents.find((agent) => agent.agent === 'deepseek-harness');
    expect(dsh).toMatchObject({
      detected: true,
      installed: true,
      projectId: 'p1',
      profile: 'web',
    });
    expect(dsh?.profiles).toEqual([
      { profile: 'desktop', installed: false, projectId: null, apiUrl: null },
      { profile: 'web', installed: true, projectId: 'p1', apiUrl: 'https://api.provon.test' },
    ]);

    const connected = await connectAgents(f.deps, {
      projectRef: 'beta',
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'desktop' },
    });
    expect(f.calls).toContainEqual(['plugin', 'install', 'dsh', '--dsh-profile', 'desktop']);
    expect(f.calls).toContainEqual(['auth', 'token', 'set', '--project', 'p2']);
    const connectedDsh = connected.agents.find((agent) => agent.agent === 'deepseek-harness');
    expect(connectedDsh).toMatchObject({
      installed: true,
      projectId: 'p2',
      profile: 'desktop',
    });
    expect(connectedDsh?.profiles).toEqual([
      { profile: 'desktop', installed: true, projectId: 'p2', apiUrl: 'https://api.provon.test' },
      { profile: 'web', installed: true, projectId: 'p1', apiUrl: 'https://api.provon.test' },
    ]);
    expect((await f.deps.stateStore.read()).profiles).toEqual({ 'deepseek-harness': ['desktop'] });
    expect(await readFile(f.dshProfiles.get('desktop')!.configPath, 'utf8')).toContain(
      'projectId: p2',
    );

    const disconnected = await disconnectAgents(f.deps, {
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'desktop' },
    });
    expect(f.calls).toContainEqual(['plugin', 'uninstall', 'dsh', '--dsh-profile', 'desktop']);
    const after = disconnected.agents.find((agent) => agent.agent === 'deepseek-harness');
    expect(after?.profiles).toEqual([
      { profile: 'desktop', installed: false, projectId: null, apiUrl: null },
      { profile: 'web', installed: true, projectId: 'p1', apiUrl: 'https://api.provon.test' },
    ]);
    expect((await f.deps.stateStore.read()).profiles).toEqual({});
    expect(f.keys.size).toBe(0);
    expect(f.revoked).toHaveLength(1);
  });

  it('rolls back DeepSeek Harness profile files when a later step fails', async () => {
    const f = await fixture({ dshProfiles: ['web'] });
    const entry = f.dshProfiles.get('web')!;
    const patchBefore = await readFile(entry.configPath, 'utf8');
    const manifestBefore = await readFile(entry.manifestPath, 'utf8');
    const stateBefore = await readFile(f.deps.stateStore.filePath, 'utf8').catch(() => null);

    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, {
        projectRef: 'p2',
        agents: ['claude-code', 'deepseek-harness'],
        profiles: { 'deepseek-harness': 'web' },
      }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(await readFile(entry.configPath, 'utf8')).toBe(patchBefore);
    expect(await readFile(entry.manifestPath, 'utf8')).toBe(manifestBefore);
    expect(existsSync(f.claudePath)).toBe(false);
    expect(f.keys.size).toBe(0);
    expect(f.revoked).toHaveLength(1);
    expect(await readFile(f.deps.stateStore.filePath, 'utf8').catch(() => null)).toBe(stateBefore);
  });

  it('disconnects desktop-connected DeepSeek Harness profiles during sign-out cleanup', async () => {
    const f = await fixture({ dshProfiles: ['web'] });
    await connectAgents(f.deps, {
      projectRef: 'p2',
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'web' },
    });
    const key = [...f.keys.values()][0]!;
    expect(await listDesktopManagedAgents(f.deps)).toEqual(['deepseek-harness']);

    await disconnectAgents(f.deps, { agents: ['deepseek-harness'] });

    expect(f.revoked).toContain(key.id);
    expect(f.dshProfiles.get('web')?.installed).toBe(false);
    expect(await readFile(f.dshProfiles.get('web')!.configPath, 'utf8')).not.toContain(
      'id: provon',
    );
  });

  it('lists locally installed agents for the Workbench bridge', async () => {
    const f = await fixture({ dshProfiles: ['desktop'] });
    expect(await listLocalAgentConnections(f.deps)).toEqual([]);

    await connectAgents(f.deps, { projectRef: 'beta', agents: ['claude-code'] });
    await connectAgents(f.deps, { projectRef: 'p1', agents: ['deepseek-harness'] });

    expect(await listLocalAgentConnections(f.deps)).toEqual([
      { agent: 'claude-code', projectId: 'p2' },
      { agent: 'deepseek-harness', projectId: 'p1' },
    ]);
  });
});
