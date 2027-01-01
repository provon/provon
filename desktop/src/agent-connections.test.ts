import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  clearDesktopCredentials,
  connectAgents,
  disconnectAgents,
  disconnectDesktopManagedAgents,
  listConnections,
  listDesktopManagedAgents,
  listLocalAgentConnections,
  syncDeviceAgentConnections,
  type ConnectionDeps,
  type HookAgentStatus,
  type HookEditionStatus,
} from './agent-connections.js';
import { ConnectionStateStore } from './connection-state.js';

interface KeyRecord {
  id: string;
  organizationId: string;
  scope: 'org';
  projectId: null;
  name: string;
  secretKey: string;
  capabilities: string[];
}

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface DshProfileFixture {
  profile: string;
  installed: boolean;
  orgId: string | null;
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
    skipHookUninstall?: boolean;
    signedOut?: boolean;
    dshProfiles?: string[];
    dshInstalled?: string[];
    invalidCreatedKey?: boolean;
    withHermes?: boolean;
    withWorkBuddy?: boolean;
    workBuddyInstalledEditions?: string[];
  } = {},
) {
  let failOn = options.failOn;
  const root = await mkdtemp(join(tmpdir(), 'provon-desktop-agents-'));
  roots.push(root);
  const claudePath = join(root, 'claude-settings.json');
  const codexPath = join(root, 'codex-hooks.json');
  const codexTrustPath = join(root, 'config.toml');
  const hermesConfigPath = join(root, '.hermes', 'config.yaml');
  const hermesGuardScript = join(root, '.hermes', 'agent-hooks', 'provon-guard.sh');
  const hermesTraceScript = join(root, '.hermes', 'agent-hooks', 'provon-trace.sh');
  const workBuddyPaths = {
    international: join(root, '.workbuddy-ai', 'settings.json'),
    cn: join(root, '.workbuddy', 'settings.json'),
  };
  const workBuddyInstalledEditions = new Set(
    options.workBuddyInstalledEditions ?? ['international'],
  );
  const cliConfigPath = join(root, 'cloud-cli', 'config.json');
  const stateStore = new ConnectionStateStore(join(root, 'agent-connections.json'));
  const organizations = [
    { id: 'org1', slug: 'org', name: 'Org', kind: 'standard', role: 'OWNER' },
    { id: 'org2', slug: 'other', name: 'Other Org', kind: 'standard', role: 'OWNER' },
  ];

  const dshProfiles = new Map<string, DshProfileFixture>();
  for (const profile of options.dshProfiles ?? []) {
    const dir = join(root, 'dsh', 'profiles', profile);
    await mkdir(dir, { recursive: true });
    const installed = options.dshInstalled?.includes(profile) ?? false;
    const entry: DshProfileFixture = {
      profile,
      installed,
      orgId: installed ? 'org1' : null,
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
        ? '- id: provon\n  config:\n    apiKey: sk_existing\n    apiOrigin: https://api.provon.test\n    orgId: org1\n'
        : '[]\n',
    );
    dshProfiles.set(profile, entry);
  }

  const files = new Map<string, string>();
  const detected = new Set(['claude-code', 'codex']);
  const keys = new Map<string, KeyRecord>();
  const keyRequests: Array<{ organizationId: string; body: Record<string, unknown> }> = [];
  const revoked: string[] = [];
  const connectionReports: Array<{
    keyId: string;
    device_id: string;
    deviceName: string;
    agents: string[];
  }> = [];
  let creations = 0;
  let nextKey = 1;
  const calls: string[][] = [];
  const invocations: Array<{ args: string[]; env: Record<string, string> }> = [];

  const dshStatus = () => {
    const profiles = [...dshProfiles.values()].sort((a, b) => a.profile.localeCompare(b.profile));
    const names = profiles.map((entry) => entry.profile);
    const selectedProfile = names.length === 1 ? names[0]! : null;
    const selected = selectedProfile
      ? profiles.find((entry) => entry.profile === selectedProfile)
      : undefined;
    return {
      presence: profiles.length > 0 ? 'installed' : 'not-found',
      connectable: profiles.length > 0,
      cliAvailable: profiles.length > 0,
      profiles: names,
      selectedProfile,
      bundleInstalled: selected?.installed ?? false,
      keyConfigured: selected?.keyConfigured ?? false,
      apiOrigin: selected?.apiOrigin ?? null,
      orgId: selected?.orgId ?? null,
      mode: selected?.installed ? 'protect' : null,
      guardFailMode: null,
      profileStatuses: profiles.map((entry) => ({
        profile: entry.profile,
        bundleInstalled: entry.installed,
        keyConfigured: entry.keyConfigured,
        apiOrigin: entry.apiOrigin,
        orgId: entry.orgId,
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
      return Response.json({ organizations });
    }
    if (path === '/v1/agent-connections' && init?.method === 'PUT') {
      const authorization = new Headers(init.headers).get('authorization');
      const key = [...keys.values()].find((entry) => authorization === `Bearer ${entry.secretKey}`);
      if (!key) return new Response(null, { status: 401 });
      const payload = JSON.parse(String(init.body)) as {
        device_id: string;
        deviceName: string;
        agents: string[];
      };
      connectionReports.push({ keyId: key.id, ...payload });
      return new Response(null, { status: 204 });
    }
    const listMatch = /^\/v1\/organizations\/([^/]+)\/api-keys$/.exec(path);
    if (listMatch) {
      const organizationId = decodeURIComponent(listMatch[1]!);
      if (init?.method === 'POST') {
        creations += 1;
        const id = `key_${nextKey++}`;
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        keyRequests.push({ organizationId, body });
        const record: KeyRecord = {
          id,
          organizationId,
          scope: 'org',
          projectId: null,
          name: typeof body.name === 'string' ? body.name : 'Desktop Agent Hooks',
          secretKey: `secret_${id}`,
          capabilities: Array.isArray(body.capabilities) ? (body.capabilities as string[]) : [],
        };
        keys.set(id, record);
        if (options.invalidCreatedKey) {
          return Response.json({ id, organizationId, scope: 'org', name: record.name });
        }
        return Response.json(record, { status: 201 });
      }
      const organization = organizations.find((entry) => entry.id === organizationId);
      return Response.json({
        organization: {
          id: organizationId,
          name: organization?.name ?? organizationId,
          role: 'OWNER',
        },
        apiKeys: [...keys.values()].filter((key) => key.organizationId === organizationId),
      });
    }
    const deleteMatch = /^\/v1\/organizations\/([^/]+)\/api-keys\/([^/]+)$/.exec(path);
    if (deleteMatch && init?.method === 'DELETE') {
      const organizationId = decodeURIComponent(deleteMatch[1]!);
      const id = decodeURIComponent(deleteMatch[2]!);
      const key = keys.get(id);
      if (!key || key.organizationId !== organizationId) {
        return new Response('{}', { status: 404 });
      }
      keys.delete(id);
      revoked.push(id);
      return Response.json({ ok: true });
    }
    return new Response('{}', { status: 404 });
  };

  const statusAgents = (): HookAgentStatus[] => {
    const hookInstallation = (path: string) => {
      let binding: {
        orgId: string | null;
        apiUrl: string | null;
      } | null = null;
      const installed = existsSync(path);
      if (installed) {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
          org_id?: string | null;
          orgId?: string | null;
          api_url?: string | null;
          apiUrl?: string | null;
        };
        const orgId = parsed.org_id ?? parsed.orgId ?? null;
        if (orgId) {
          binding = {
            orgId,
            apiUrl: parsed.api_url ?? parsed.apiUrl ?? null,
          };
        }
      }
      return {
        guard: { installed, path },
        trace: { installed, path },
        binding,
      };
    };
    const agents: HookAgentStatus[] = [
      ['claude-code', 'claude', claudePath],
      ['codex', 'codex', codexPath],
    ].map(([agent, target, path]) => ({
      agent: agent!,
      target: target!,
      presence: detected.has(agent!)
        ? 'installed'
        : existsSync(path!)
          ? 'config-only'
          : 'not-found',
      connectable: detected.has(agent!),
      ...hookInstallation(path!),
      editions: [],
      selectedEdition: null,
    }));
    if (options.withWorkBuddy) {
      const editions: HookEditionStatus[] = Object.entries(workBuddyPaths).map(
        ([edition, path]) => {
          const connectable = workBuddyInstalledEditions.has(edition);
          const installation = hookInstallation(path);
          return {
            edition,
            label: edition === 'international' ? 'WorkBuddy AI' : 'WorkBuddy',
            presence: connectable
              ? 'installed'
              : installation.guard.installed
                ? 'config-only'
                : 'not-found',
            connectable,
            ...installation,
          };
        },
      );
      const connectable = editions.filter((entry) => entry.connectable);
      const installedHooks = editions.filter((entry) => entry.guard.installed);
      const selected = connectable.length === 1 ? connectable[0] : undefined;
      const selectedInstallation =
        selected ?? (installedHooks.length === 1 ? installedHooks[0] : undefined);
      agents.push({
        agent: 'workbuddy',
        target: 'workbuddy',
        editions,
        selectedEdition: selected?.edition ?? null,
        presence:
          connectable.length > 0
            ? 'installed'
            : installedHooks.length > 0
              ? 'config-only'
              : 'not-found',
        connectable: connectable.length > 0,
        guard: selectedInstallation?.guard ?? { installed: false, path: null },
        trace: selectedInstallation?.trace ?? { installed: false, path: null },
        binding: selectedInstallation?.binding ?? null,
      });
    }
    if (options.withHermes) {
      const content = existsSync(hermesConfigPath) ? readFileSync(hermesConfigPath, 'utf8') : '';
      const orgBinding = /org_id: (\S+)/.exec(content);
      agents.push({
        agent: 'hermes',
        target: 'hermes',
        presence: 'installed',
        connectable: true,
        guard: { installed: content.includes('pre_tool_call:'), path: hermesConfigPath },
        trace: { installed: content.includes('pre_llm_call:'), path: hermesConfigPath },
        binding: orgBinding
          ? {
              orgId: orgBinding[1]!,
              apiUrl: null,
            }
          : null,
        editions: [],
        selectedEdition: null,
      });
    }
    return agents;
  };

  function hookPath(agent: string, args: string[]): string {
    if (agent === 'claude-code') return claudePath;
    if (agent === 'codex') return codexPath;
    if (agent === 'workbuddy' && args.includes('--edition')) {
      const edition = args[args.indexOf('--edition') + 1];
      if (edition === 'international' || edition === 'cn') return workBuddyPaths[edition];
    }
    throw new Error(`No fixture path for ${agent}`);
  }

  const cli = async <T>(args: string[], env: Record<string, string> = {}): Promise<T> => {
    calls.push(args);
    invocations.push({ args: [...args], env: { ...env } });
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
        orgId: env['PROVON_ORG_ID'] ?? null,
        apiOrigin: env['PROVON_API_URL'] ?? null,
        keyConfigured: Boolean(env['PROVON_API_KEY']),
        configPath: join(dir, 'cordis.patch.yml'),
        manifestPath: join(dir, 'package.json'),
        lockfilePath: join(dir, 'pnpm-lock.yaml'),
      };
      await writeFile(
        entry.configPath,
        [
          '- id: provon',
          '  config:',
          `    apiKey: ${env['PROVON_API_KEY']}`,
          `    apiOrigin: ${entry.apiOrigin}`,
          ...(entry.orgId ? [`    orgId: ${entry.orgId}`] : []),
          '',
        ].join('\n'),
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
        entry.orgId = null;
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
        if (agent === 'hermes') {
          const config = [
            'hooks:',
            '  pre_tool_call:',
            `    - command: ${hermesGuardScript}`,
            '  pre_llm_call:',
            `    - command: ${hermesTraceScript}`,
            ...(env['PROVON_ORG_ID'] ? [`org_id: ${env['PROVON_ORG_ID']}`] : []),
            '',
          ].join('\n');
          await mkdir(dirname(hermesGuardScript), { recursive: true });
          await writeFile(hermesConfigPath, config);
          await writeFile(hermesGuardScript, `guard:${env['PROVON_API_KEY']}\n`, { mode: 0o755 });
          await writeFile(hermesTraceScript, `trace:${env['PROVON_API_KEY']}\n`, { mode: 0o755 });
        } else {
          const path = hookPath(agent, args);
          const content = JSON.stringify({
            ...(env['PROVON_ORG_ID'] ? { org_id: env['PROVON_ORG_ID'] } : {}),
            api_key: env['PROVON_API_KEY'],
            api_url: env['PROVON_API_URL'] ?? null,
          });
          files.set(path, content);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, content);
          if (agent === 'codex') {
            await writeFile(codexTrustPath, `trusted:${env['PROVON_ORG_ID'] ?? ''}\n`);
          }
        }
        if (options.failAfterFirstHook && index === 0)
          throw new Error('partial hook install failure');
      }
      return { installed: agents.flatMap(() => [{}, {}]), skipped: [] } as T;
    }
    if (args[0] === 'hook' && args[1] === 'uninstall') {
      const agents = (args[args.indexOf('--agent') + 1] ?? '').split(',').filter(Boolean);
      for (const agent of agents) {
        if (agent === 'hermes') {
          await rm(hermesConfigPath, { force: true });
          await rm(hermesGuardScript, { force: true });
          await rm(hermesTraceScript, { force: true });
          continue;
        }
        const path = hookPath(agent, args);
        files.delete(path);
        await rm(path, { force: true });
        if (agent === 'codex') await rm(codexTrustPath, { force: true });
      }
      return {
        results: [],
        totalRemoved: agents.length,
        skipped: options.skipHookUninstall ? [{ reason: 'another hook could not be removed' }] : [],
      } as T;
    }
    if (args[0] === 'auth' && args[1] === 'token' && args[2] === 'set') {
      const organizationId = args.includes('--org') ? (args[args.indexOf('--org') + 1] ?? '') : '';
      await mkdir(join(root, 'cloud-cli'), { recursive: true });
      await writeFile(
        cliConfigPath,
        JSON.stringify({
          version: 3,
          activeProfile: 'default',
          profiles: {
            default: {
              apiUrl: env['PROVON_API_URL'],
              organizationId,
              credential: { type: 'organization_api_key', apiKey: env['PROVON_API_KEY'] },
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
    if (args[0] === 'runner' && args[1] === 'status') {
      return { deviceId: 'device-local', deviceName: 'test-mac' } as T;
    }
    if (args[0] === 'runner' && args[1] === 'start') {
      return { started: true, alreadyRunning: false } as T;
    }
    if (args[0] === 'runner' && args[1] === 'stop') {
      return { stopped: true, running: false } as T;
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
    hermesConfigPath,
    hermesGuardScript,
    hermesTraceScript,
    workBuddyPaths,
    workBuddyInstalledEditions,
    cliConfigPath,
    keys,
    keyRequests,
    connectionReports,
    revoked,
    calls,
    invocations,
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
  it('publishes installed agents on connect and refresh, and removes them on disconnect', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code', 'codex'] });
    expect(f.connectionReports.at(-1)).toEqual({
      keyId: 'key_1',
      device_id: 'device-local',
      deviceName: 'test-mac',
      agents: ['claude-code', 'codex'],
    });

    await disconnectAgents(f.deps, { organizationRef: 'org', agents: ['codex'] });
    await syncDeviceAgentConnections(f.deps);
    expect(f.connectionReports.slice(-2).map(({ agents }) => agents)).toEqual([
      ['claude-code'],
      ['claude-code'],
    ]);

    await disconnectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    expect(f.connectionReports.at(-1)?.agents).toEqual([]);
    expect(f.revoked).toEqual(['key_1']);
  });

  it('revokes a newly created key when the API returns an invalid payload', async () => {
    const f = await fixture({ invalidCreatedKey: true });

    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] }),
    ).rejects.toThrow('Provon returned an invalid organization key.');

    expect(f.keys.size).toBe(0);
    expect(f.revoked).toEqual(['key_1']);
  });

  it('grants tasks:run on the device key and starts the bundled task runner after connecting', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });

    const key = [...f.keys.values()][0]!;
    expect(key).toMatchObject({ organizationId: 'org1', scope: 'org', projectId: null });
    expect(key.capabilities).toEqual([
      'guard:invoke',
      'telemetry:ingest',
      'tasks:run',
      'memory:read',
      'memory:write',
      'guides:read',
    ]);
    expect(f.keyRequests).toEqual([
      expect.objectContaining({
        organizationId: 'org1',
        body: expect.objectContaining({ scope: 'org' }),
      }),
    ]);
    expect(f.calls).toContainEqual(['runner', 'start']);
  });

  it('replaces a stored device key that lacks tasks:run', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    const legacyKey = [...f.keys.values()][0]!;
    legacyKey.capabilities = ['guard:invoke', 'telemetry:ingest'];

    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    expect(f.creations).toBe(2);
    const replacement = [...f.keys.values()].find((key) => key.id !== legacyKey.id);
    expect(replacement?.capabilities).toEqual([
      'guard:invoke',
      'telemetry:ingest',
      'tasks:run',
      'memory:read',
      'memory:write',
      'guides:read',
    ]);
    const state = await f.deps.stateStore.read();
    expect(state.keys.org1?.keyId).toBe(replacement?.id);
  });

  it('connects selected agents once to the organization and reuses the org key across organization references', async () => {
    const f = await fixture();
    const first = await connectAgents(f.deps, {
      organizationRef: 'org',
      agents: ['claude-code', 'codex'],
    });
    expect(f.creations).toBe(1);
    expect(first.organization).toMatchObject({ id: 'org1', slug: 'org', name: 'Org' });
    expect(first.agents).toEqual([
      expect.objectContaining({
        agent: 'claude-code',
        installed: true,
        organizationId: 'org1',
        apiUrl: 'https://api.provon.test',
      }),
      expect.objectContaining({
        agent: 'codex',
        installed: true,
        organizationId: 'org1',
        apiUrl: 'https://api.provon.test',
      }),
      expect.objectContaining({
        agent: 'deepseek-harness',
        presence: 'not-found',
        connectable: false,
        installed: false,
        profiles: [],
      }),
    ]);
    expect(first.agents.find((agent) => agent.agent === 'claude-code')?.configPath).toBe(
      f.claudePath,
    );
    const claudeConfig = JSON.parse(await readFile(f.claudePath, 'utf8')) as Record<
      string,
      unknown
    >;
    expect(claudeConfig).toMatchObject({
      org_id: 'org1',
      api_key: 'secret_key_1',
      api_url: 'https://api.provon.test',
    });
    expect(claudeConfig).not.toHaveProperty('project_id');
    expect(JSON.parse(await readFile(f.codexPath, 'utf8'))).toMatchObject({ org_id: 'org1' });
    expect(f.calls).toContainEqual(['auth', 'token', 'set', '--org', 'org1']);
    const cliProfile = JSON.parse(await readFile(f.cliConfigPath, 'utf8')).profiles.default;
    expect(cliProfile).toMatchObject({ organizationId: 'org1' });
    expect(cliProfile).not.toHaveProperty('projectId');
    const state = await f.deps.stateStore.read();
    expect(state.agents.sort()).toEqual(['claude-code', 'codex']);
    expect(state.keys.org1).toMatchObject({ keyId: 'key_1', secret: 'secret_key_1' });
    const hookInstall = f.invocations.find(
      ({ args }) => args[0] === 'hook' && args[1] === 'install',
    );
    expect(hookInstall?.env).toMatchObject({
      PROVON_ORG_ID: 'org1',
      PROVON_API_KEY: 'secret_key_1',
      PROVON_API_URL: 'https://api.provon.test',
    });
    expect(hookInstall?.env).not.toHaveProperty('PROVON_PROJECT_ID');

    const shared = await connectAgents(f.deps, { organizationRef: 'org1', agents: ['codex'] });
    expect(f.creations).toBe(1);
    expect(shared.organization).toMatchObject({ id: 'org1', slug: 'org', name: 'Org' });
    expect(shared.agents.find((agent) => agent.agent === 'codex')).toMatchObject({
      organizationId: 'org1',
    });
    expect(f.calls).toContainEqual(['auth', 'token', 'set', '--org', 'org1']);
    expect(JSON.parse(await readFile(f.cliConfigPath, 'utf8')).profiles.default).toMatchObject({
      organizationId: 'org1',
    });

    const again = await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    expect(f.creations).toBe(1);
    expect(again.agents.find((agent) => agent.agent === 'claude-code')?.organizationId).toBe(
      'org1',
    );
  });

  it('keeps the old key while another agent still reports to that organization', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code', 'codex'] });
    const oldKey = [...f.keys.values()].find((key) => key.organizationId === 'org1')!;

    const switched = await connectAgents(f.deps, {
      organizationRef: 'other',
      agents: ['claude-code'],
    });
    expect(f.creations).toBe(2);
    expect(switched.organization).toMatchObject({ id: 'org2', slug: 'other', name: 'Other Org' });
    expect(switched.agents.find((agent) => agent.agent === 'claude-code')?.organizationId).toBe(
      'org2',
    );
    expect(switched.agents.find((agent) => agent.agent === 'codex')?.organizationId).toBe('org1');
    expect(f.keys.has(oldKey.id)).toBe(true);
    let state = await f.deps.stateStore.read();
    expect(state.keys.org1?.keyId).toBe(oldKey.id);
    expect(state.keys.org2).toBeDefined();

    const allOnOther = await connectAgents(f.deps, { organizationRef: 'org2', agents: ['codex'] });
    expect(
      allOnOther.agents
        .filter((agent) => agent.agent !== 'deepseek-harness')
        .every((agent) => agent.organizationId === 'org2'),
    ).toBe(true);
    expect(f.keys.has(oldKey.id)).toBe(false);
    expect(f.revoked).toContain(oldKey.id);
    state = await f.deps.stateStore.read();
    expect(state.keys.org1).toBeUndefined();
    expect(state.keys.org2).toBeDefined();
  });

  it('rolls back local files and the new organization key when the profile write fails', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code', 'codex'] });
    const alphaKey = [...f.keys.values()].find((key) => key.organizationId === 'org1')!;
    const claudeBefore = await readFile(f.claudePath, 'utf8');
    const codexBefore = await readFile(f.codexPath, 'utf8');
    const configBefore = await readFile(f.cliConfigPath, 'utf8');
    const stateBefore = await readFile(f.deps.stateStore.filePath, 'utf8');

    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, { organizationRef: 'other', agents: ['claude-code'] }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(await readFile(f.claudePath, 'utf8')).toBe(claudeBefore);
    expect(await readFile(f.codexPath, 'utf8')).toBe(codexBefore);
    expect(await readFile(f.cliConfigPath, 'utf8')).toBe(configBefore);
    expect(await readFile(f.deps.stateStore.filePath, 'utf8')).toBe(stateBefore);
    expect(f.keys.has(alphaKey.id)).toBe(true);
    expect([...f.keys.values()].filter((key) => key.organizationId === 'org2')).toHaveLength(0);
    expect(f.revoked).toHaveLength(1);

    const after = await listConnections(f.deps, 'org');
    expect(after.organization).toMatchObject({ id: 'org1', slug: 'org', name: 'Org' });
    expect(
      after.agents
        .filter((agent) => agent.agent !== 'deepseek-harness')
        .every((agent) => agent.organizationId === 'org1'),
    ).toBe(true);
  });

  it('restores files when hook install fails partway through', async () => {
    const f = await fixture({ failAfterFirstHook: true });
    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code', 'codex'] }),
    ).rejects.toThrow(/partial hook install failure/);
    expect(existsSync(f.claudePath)).toBe(false);
    expect(existsSync(f.codexPath)).toBe(false);
    expect(f.keys.size).toBe(0);
    expect(f.revoked.length).toBe(1);
  });

  it('disconnects per agent, clears the profile, and revokes unreferenced keys', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code', 'codex'] });
    const key = [...f.keys.values()][0]!;

    const afterOne = await disconnectAgents(f.deps, { agents: ['claude-code'] });
    expect(afterOne.agents.find((agent) => agent.agent === 'claude-code')?.installed).toBe(false);
    const codex = afterOne.agents.find((agent) => agent.agent === 'codex');
    expect(codex?.installed).toBe(true);
    expect(codex?.organizationId).toBe('org1');
    expect(f.keys.has(key.id)).toBe(true);
    expect(f.calls.filter(([command]) => command === 'runner').at(-1)).toEqual(['runner', 'start']);
    const cliProfile = JSON.parse(await readFile(f.cliConfigPath, 'utf8')).profiles.default;
    expect(cliProfile).toMatchObject({ organizationId: 'org1' });
    expect(cliProfile).not.toHaveProperty('projectId');

    const afterAll = await disconnectAgents(f.deps, {
      agents: ['codex'],
      organizationRef: 'org',
    });
    expect(afterAll.agents.every((agent) => !agent.installed)).toBe(true);
    expect(afterAll.organization).toMatchObject({ id: 'org1', slug: 'org', name: 'Org' });
    expect(f.keys.has(key.id)).toBe(false);
    expect(f.revoked).toContain(key.id);
    await expect(readFile(f.cliConfigPath, 'utf8')).rejects.toThrow();
    expect(f.calls.filter(([command]) => command === 'runner').at(-1)).toEqual(['runner', 'stop']);
  });

  it('clears the CLI profile and tracked device keys after disconnecting managed agents', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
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
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    const key = [...f.keys.values()][0]!;
    await writeFile(f.codexPath, JSON.stringify({ org_id: 'org1', api_url: null }));

    await disconnectAgents(f.deps, { agents: ['claude-code'] });
    await clearDesktopCredentials(f.deps);

    expect(f.keys.has(key.id)).toBe(true);
    expect(f.revoked).not.toContain(key.id);
    expect(existsSync(f.codexPath)).toBe(true);
    const state = await f.deps.stateStore.read();
    expect(state.agents).toEqual([]);
    expect(state.keys.org1).toEqual({
      keyId: key.id,
      secret: key.secretKey,
      name: 'Desktop Agent Hooks (test-mac)',
    });
    await expect(readFile(f.cliConfigPath, 'utf8')).rejects.toThrow();
  });

  it('connects and disconnects newly supported hook agents such as Hermes', async () => {
    const f = await fixture({ withHermes: true });
    const view = await connectAgents(f.deps, { organizationRef: 'org', agents: ['hermes'] });
    expect(f.calls).toContainEqual(['hook', 'install', '--agent', 'hermes']);
    expect(view.agents.find((agent) => agent.agent === 'hermes')).toMatchObject({
      presence: 'installed',
      connectable: true,
      installed: true,
      organizationId: 'org1',
    });
    const config = await readFile(f.hermesConfigPath, 'utf8');
    expect(config).toContain('org_id: org1');
    expect(config).not.toContain('project_id');
    expect(existsSync(f.hermesGuardScript)).toBe(true);
    expect(existsSync(f.hermesTraceScript)).toBe(true);

    const after = await disconnectAgents(f.deps, { agents: ['hermes'] });
    expect(after.agents.find((agent) => agent.agent === 'hermes')?.installed).toBe(false);
    expect(existsSync(f.hermesConfigPath)).toBe(false);
    expect(existsSync(f.hermesGuardScript)).toBe(false);
    expect(existsSync(f.hermesTraceScript)).toBe(false);
  });

  it('rolls back Hermes config and wrapper scripts when a switch fails', async () => {
    const f = await fixture({ withHermes: true });
    await mkdir(dirname(f.hermesGuardScript), { recursive: true });
    await writeFile(f.hermesConfigPath, 'old-config\n');
    await writeFile(f.hermesGuardScript, 'old-guard\n');

    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['hermes'] }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(await readFile(f.hermesConfigPath, 'utf8')).toBe('old-config\n');
    expect(await readFile(f.hermesGuardScript, 'utf8')).toBe('old-guard\n');
    expect(existsSync(f.hermesTraceScript)).toBe(false);
    expect(f.keys.size).toBe(0);
  });

  it('restores the Codex trust config when a switch fails', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['codex'] });
    const trustedBefore = await readFile(f.codexTrustPath, 'utf8');
    expect(trustedBefore).toContain('org1');

    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, { organizationRef: 'other', agents: ['codex'] }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(await readFile(f.codexTrustPath, 'utf8')).toBe(trustedBefore);
    expect(await readFile(f.codexPath, 'utf8')).toContain('"org_id":"org1"');
  });

  it('keeps an already installed DeepSeek Harness profile when a switch fails', async () => {
    const f = await fixture({ dshProfiles: ['web'], dshInstalled: ['web'] });
    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token' && args[2] === 'set');
    await expect(
      connectAgents(f.deps, {
        organizationRef: 'org',
        agents: ['deepseek-harness'],
        profiles: { 'deepseek-harness': 'web' },
      }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(f.calls).not.toContainEqual(['plugin', 'uninstall', 'dsh', '--dsh-profile', 'web']);
    expect(f.dshProfiles.get('web')?.installed).toBe(true);
    const config = await readFile(f.dshProfiles.get('web')!.configPath, 'utf8');
    expect(config).toContain('apiKey: sk_existing');
    expect(config).toContain('orgId: org1');
    expect(f.keys.size).toBe(0);
  });

  it('reinstalls a DeepSeek Harness profile when a disconnect rollback runs', async () => {
    const f = await fixture({ dshProfiles: ['web'], dshInstalled: ['web'] });
    await connectAgents(f.deps, {
      organizationRef: 'org',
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
    const config = await readFile(f.dshProfiles.get('web')!.configPath, 'utf8');
    expect(config).toContain('orgId: org1');
    expect(config).toContain('apiKey: secret_key_1');
    expect((await f.deps.stateStore.read()).agents).toEqual(['deepseek-harness']);
    expect(f.keys.size).toBe(1);
  });

  it('reports a signed-out workspace without surfacing a raw API error', async () => {
    const f = await fixture({ signedOut: true });
    const view = await listConnections(f.deps, 'org');
    expect(view.signedOut).toBe(true);
    expect(view.organization).toBeNull();
    expect(view.workspaceError).toBeNull();
    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] }),
    ).rejects.toThrow('Sign in to Provon to connect agents.');
  });

  it('tracks only desktop-installed agents for sign-out cleanup', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    // Hooks installed from a terminal are present on disk but not owned by the app.
    await writeFile(f.codexPath, JSON.stringify({ org_id: 'org1', api_url: null }));
    expect(await listDesktopManagedAgents(f.deps)).toEqual(['claude-code']);
    expect((await f.deps.stateStore.read()).agents).toEqual(['claude-code']);

    await disconnectAgents(f.deps, { agents: ['claude-code'] });
    expect((await f.deps.stateStore.read()).agents).toEqual([]);
    expect(await listDesktopManagedAgents(f.deps)).toEqual([]);
    expect(existsSync(f.codexPath)).toBe(true);
  });

  it('lists DeepSeek Harness profiles and connects through the plugin surface', async () => {
    const f = await fixture({ dshProfiles: ['desktop', 'web'], dshInstalled: ['web'] });
    const listed = await listConnections(f.deps, 'org');
    const dsh = listed.agents.find((agent) => agent.agent === 'deepseek-harness');
    expect(dsh).toMatchObject({
      presence: 'installed',
      connectable: true,
      installed: true,
      organizationId: 'org1',
      profile: 'web',
    });
    expect(dsh?.profiles).toEqual([
      expect.objectContaining({
        profile: 'desktop',
        installed: false,
        organizationId: null,
        apiUrl: null,
      }),
      expect.objectContaining({
        profile: 'web',
        installed: true,
        organizationId: 'org1',
        apiUrl: 'https://api.provon.test',
      }),
    ]);

    const connected = await connectAgents(f.deps, {
      organizationRef: 'org1',
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'desktop' },
    });
    expect(f.calls).toContainEqual(['plugin', 'install', 'dsh', '--dsh-profile', 'desktop']);
    expect(f.calls).toContainEqual(['auth', 'token', 'set', '--org', 'org1']);
    const pluginInstall = f.invocations.find(
      ({ args }) => args[0] === 'plugin' && args[1] === 'install' && args[2] === 'dsh',
    );
    expect(pluginInstall?.env).toMatchObject({
      PROVON_ORG_ID: 'org1',
      PROVON_API_KEY: 'secret_key_1',
      PROVON_API_URL: 'https://api.provon.test',
    });
    expect(pluginInstall?.env).not.toHaveProperty('PROVON_PROJECT_ID');
    const connectedDsh = connected.agents.find((agent) => agent.agent === 'deepseek-harness');
    expect(connectedDsh).toMatchObject({
      installed: true,
      organizationId: 'org1',
      profile: 'desktop',
    });
    expect(connectedDsh?.profiles).toEqual([
      expect.objectContaining({
        profile: 'desktop',
        installed: true,
        organizationId: 'org1',
        apiUrl: 'https://api.provon.test',
      }),
      expect.objectContaining({
        profile: 'web',
        installed: true,
        organizationId: 'org1',
        apiUrl: 'https://api.provon.test',
      }),
    ]);
    expect((await f.deps.stateStore.read()).profiles).toEqual({ 'deepseek-harness': ['desktop'] });
    const desktopConfig = await readFile(f.dshProfiles.get('desktop')!.configPath, 'utf8');
    expect(desktopConfig).toContain('orgId: org1');
    expect(desktopConfig).not.toContain('projectId:');

    const disconnected = await disconnectAgents(f.deps, {
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'desktop' },
    });
    expect(f.calls).toContainEqual(['plugin', 'uninstall', 'dsh', '--dsh-profile', 'desktop']);
    const after = disconnected.agents.find((agent) => agent.agent === 'deepseek-harness');
    expect(after?.profiles).toEqual([
      expect.objectContaining({
        profile: 'desktop',
        installed: false,
        organizationId: null,
        apiUrl: null,
      }),
      expect.objectContaining({
        profile: 'web',
        installed: true,
        organizationId: 'org1',
        apiUrl: 'https://api.provon.test',
      }),
    ]);
    expect((await f.deps.stateStore.read()).profiles).toEqual({});
    expect(f.keys.size).toBe(1);
    expect(f.revoked).toEqual([]);

    const disconnectedAll = await disconnectAgents(f.deps, {
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'web' },
    });
    expect(
      disconnectedAll.agents.find((agent) => agent.agent === 'deepseek-harness')?.profiles,
    ).toEqual([
      expect.objectContaining({
        profile: 'desktop',
        installed: false,
        organizationId: null,
        apiUrl: null,
      }),
      expect.objectContaining({
        profile: 'web',
        installed: false,
        organizationId: null,
        apiUrl: null,
      }),
    ]);
    expect((await f.deps.stateStore.read()).keys).toEqual({});
    expect(f.keys.size).toBe(0);
    expect(f.revoked).toEqual(['key_1']);
    await expect(readFile(f.cliConfigPath, 'utf8')).rejects.toThrow();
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
        organizationRef: 'org',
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
      organizationRef: 'org',
      agents: ['deepseek-harness'],
      profiles: { 'deepseek-harness': 'web' },
    });
    const key = [...f.keys.values()][0]!;
    expect(await listDesktopManagedAgents(f.deps)).toEqual(['deepseek-harness']);

    await disconnectDesktopManagedAgents(f.deps);

    expect(f.revoked).toContain(key.id);
    expect(f.dshProfiles.get('web')?.installed).toBe(false);
    expect(await readFile(f.dshProfiles.get('web')!.configPath, 'utf8')).not.toContain(
      'id: provon',
    );
  });

  it('lists locally installed agents for the Workbench bridge', async () => {
    const f = await fixture({ dshProfiles: ['desktop'] });
    expect(await listLocalAgentConnections(f.deps)).toEqual([]);

    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    await connectAgents(f.deps, { organizationRef: 'org1', agents: ['deepseek-harness'] });

    expect(f.creations).toBe(1);
    expect(await listLocalAgentConnections(f.deps)).toEqual([
      { agent: 'claude-code', organizationId: 'org1' },
      { agent: 'deepseek-harness', organizationId: 'org1' },
    ]);
  });

  it('requires an explicit choice for ambiguous editions and tracks each organization binding', async () => {
    const f = await fixture({
      withWorkBuddy: true,
      workBuddyInstalledEditions: ['international', 'cn'],
    });
    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['workbuddy'] }),
    ).rejects.toThrow('Choose an edition');
    expect(f.creations).toBe(0);

    await connectAgents(f.deps, {
      organizationRef: 'org1',
      agents: ['workbuddy'],
      editions: { workbuddy: 'international' },
    });
    const view = await connectAgents(f.deps, {
      organizationRef: 'other',
      agents: ['workbuddy'],
      editions: { workbuddy: 'cn' },
    });
    expect(f.creations).toBe(2);
    const workbuddy = view.agents.find((agent) => agent.agent === 'workbuddy');
    expect(workbuddy?.edition).toBeNull();
    expect(workbuddy?.editions).toEqual([
      expect.objectContaining({
        edition: 'international',
        installed: true,
        organizationId: 'org1',
      }),
      expect.objectContaining({ edition: 'cn', installed: true, organizationId: 'org2' }),
    ]);
    expect((await f.deps.stateStore.read()).editions).toEqual({
      workbuddy: ['international', 'cn'],
    });
    expect(f.revoked).toEqual([]);
    expect(await listLocalAgentConnections(f.deps)).toEqual([
      { agent: 'workbuddy', organizationId: 'org1' },
      { agent: 'workbuddy', organizationId: 'org2' },
    ]);
  });

  it('pins even an automatically selected edition and restores its files on failure', async () => {
    const f = await fixture({ withWorkBuddy: true });
    await mkdir(dirname(f.workBuddyPaths.cn), { recursive: true });
    await writeFile(f.workBuddyPaths.cn, JSON.stringify({ org_id: 'org1' }));
    const unrelated = await readFile(f.workBuddyPaths.cn, 'utf8');
    f.setFailOn(({ args }) => args[0] === 'auth' && args[1] === 'token');
    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['workbuddy'] }),
    ).rejects.toThrow(/previous connection was kept/);

    expect(f.calls).toContainEqual([
      'hook',
      'install',
      '--agent',
      'workbuddy',
      '--edition',
      'international',
    ]);
    expect(existsSync(f.workBuddyPaths.international)).toBe(false);
    expect(await readFile(f.workBuddyPaths.cn, 'utf8')).toBe(unrelated);
    expect(f.revoked).toEqual(['key_1']);
  });

  it('signs out only the managed edition and retains the key used by a terminal-installed edition', async () => {
    const f = await fixture({ withWorkBuddy: true });
    await connectAgents(f.deps, { organizationRef: 'org1', agents: ['workbuddy'] });
    const key = [...f.keys.values()][0]!;
    await mkdir(dirname(f.workBuddyPaths.cn), { recursive: true });
    await writeFile(f.workBuddyPaths.cn, JSON.stringify({ org_id: 'org1' }));

    f.workBuddyInstalledEditions.clear();
    expect(await listDesktopManagedAgents(f.deps)).toEqual(['workbuddy']);
    await disconnectDesktopManagedAgents(f.deps);
    await clearDesktopCredentials(f.deps);

    expect(f.calls).toContainEqual([
      'hook',
      'uninstall',
      '--agent',
      'workbuddy',
      '--edition',
      'international',
    ]);
    expect(existsSync(f.workBuddyPaths.international)).toBe(false);
    expect(existsSync(f.workBuddyPaths.cn)).toBe(true);
    expect(f.keys.has(key.id)).toBe(true);
    expect(f.revoked).not.toContain(key.id);
    const state = await f.deps.stateStore.read();
    expect(state.editions).toEqual({});
    expect(state.agents).toEqual([]);
    expect(state.keys.org1).toMatchObject({ keyId: key.id });
  });

  it('lets an explicitly selected edition disconnect when only a hook config remains', async () => {
    const f = await fixture({ withWorkBuddy: true });
    await connectAgents(f.deps, { organizationRef: 'org1', agents: ['workbuddy'] });
    f.workBuddyInstalledEditions.clear();
    const status = (await listConnections(f.deps)).agents.find(
      (agent) => agent.agent === 'workbuddy',
    );
    expect(status).toMatchObject({
      presence: 'config-only',
      connectable: false,
      installed: true,
      organizationId: 'org1',
    });
    await expect(
      connectAgents(f.deps, {
        organizationRef: 'org1',
        agents: ['workbuddy'],
        editions: { workbuddy: 'international' },
      }),
    ).rejects.toThrow('cannot be connected');
    await disconnectAgents(f.deps, {
      agents: ['workbuddy'],
      editions: { workbuddy: 'international' },
    });
    expect(existsSync(f.workBuddyPaths.international)).toBe(false);
  });

  it('rolls back an edition unlink when hook uninstall reports skipped work', async () => {
    const f = await fixture({ withWorkBuddy: true, skipHookUninstall: true });
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['workbuddy'] });
    const initialConfig = await readFile(f.workBuddyPaths.international, 'utf8');

    await expect(disconnectAgents(f.deps, { agents: ['workbuddy'] })).rejects.toThrow(
      /Some hooks could not be removed.*previous connection was kept/,
    );

    expect(await readFile(f.workBuddyPaths.international, 'utf8')).toBe(initialConfig);
    expect((await f.deps.stateStore.read()).editions).toEqual({ workbuddy: ['international'] });
    expect(f.revoked).toEqual([]);
  });

  it('surfaces a partial scan without false missing rows or revoking keys', async () => {
    const f = await fixture();
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['claude-code'] });
    const oldKey = [...f.keys.values()][0]!;
    f.setFailOn(({ args }) => args[0] === 'plugin' && args[1] === 'status');

    const view = await connectAgents(f.deps, { organizationRef: 'org1', agents: ['claude-code'] });
    expect(view.scanError).toContain('Could not scan DeepSeek Harness');
    expect(view.agents.map((row) => row.agent)).toEqual(['claude-code', 'codex']);
    expect(f.keys.has(oldKey.id)).toBe(true);
    await expect(listLocalAgentConnections(f.deps)).rejects.toThrow(
      'Could not scan DeepSeek Harness',
    );
    await expect(
      connectAgents(f.deps, { organizationRef: 'org', agents: ['deepseek-harness'] }),
    ).rejects.toThrow('Could not scan DeepSeek Harness');
  });

  it('does not forget ownership or revoke keys when a managed custom edition is no longer discoverable', async () => {
    const f = await fixture({ withWorkBuddy: true });
    await connectAgents(f.deps, { organizationRef: 'org', agents: ['workbuddy'] });
    const state = await f.deps.stateStore.read();
    // Simulate restarting outside the terminal that defined the custom config directory.
    await f.deps.stateStore.write({ ...state, editions: { workbuddy: ['custom'] } });
    await rm(f.workBuddyPaths.international);

    await expect(listDesktopManagedAgents(f.deps)).rejects.toThrow(
      'managed workbuddy edition (custom)',
    );
    await connectAgents(f.deps, { organizationRef: 'org1', agents: ['claude-code'] });
    await clearDesktopCredentials(f.deps);

    expect(f.revoked).toEqual([]);
    const after = await f.deps.stateStore.read();
    expect(after.editions).toEqual({ workbuddy: ['custom'] });
    expect(after.keys.org1).toMatchObject({ keyId: state.keys.org1?.keyId });
  });
});
