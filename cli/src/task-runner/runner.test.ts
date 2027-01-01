import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as agentDiscovery from '../agent-hooks/agent-discovery.js';
import * as connections from './agent-connections.js';
import type { CliRuntime } from '../cli-runtime.js';
import {
  dispatchRunnerCheck,
  runTaskRunner,
  runTaskRunnerCheck,
  runnerHeartbeatIntervalMs,
  runnerStateMatchesSelection,
  taskTelemetryEnvironment,
} from './runner.js';
import { RunnerApi, type RunnerCheck, type RunnerCheckResult } from './api.js';
import { dispatchableAgent } from './agents.js';
import { runnerPaths, writePidRecord, type TaskRunnerState } from './state.js';

const directories: string[] = [];
const children: ReturnType<typeof spawn>[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const child of children.splice(0)) child.kill('SIGKILL');
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-task-runner-'));
  directories.push(directory);
  return directory;
}

function liveChild(): { pid: number } {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
  });
  children.push(child);
  if (!child.pid) throw new Error('child process did not start');
  return { pid: child.pid };
}

describe('runTaskRunner', () => {
  it('refuses to start while another live runner owns the state directory', async () => {
    const directory = await tempDir();
    const env = { PROVON_RUNNER_DIR: directory };
    const paths = runnerPaths(env);
    const child = liveChild();
    await writePidRecord(paths, {
      pid: child.pid,
      entry: 'provon',
      cliVersion: '0.0.0',
      startedAt: Date.now(),
    });
    const runtime = { env } as unknown as CliRuntime;
    await expect(
      runTaskRunner({ runtime, version: '0.0.0' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'runner.already_running' });
  });

  it('ignores a pid record whose process was started at another time', async () => {
    const directory = await tempDir();
    const env = { PROVON_RUNNER_DIR: directory };
    const paths = runnerPaths(env);
    const child = liveChild();
    await writePidRecord(paths, {
      pid: child.pid,
      entry: 'provon',
      cliVersion: '0.0.0',
      startedAt: Date.now() - 3_600_000,
    });
    const runtime = {
      env,
      authStore: { read: async () => null },
      fetchImpl: async () => {
        throw new Error('offline');
      },
    } as unknown as CliRuntime;
    await expect(
      runTaskRunner({ runtime, version: '0.0.0' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'runner.no_profiles' });
  });

  it('registers the issued agent credential id for user access profiles', async () => {
    const directory = await tempDir();
    const agent = join(directory, 'pi-test');
    await writeFile(agent, `#!${process.execPath}\nprocess.exit(0);\n`, { mode: 0o700 });
    const discover = agentDiscovery.createAgentDiscovery;
    vi.spyOn(agentDiscovery, 'createAgentDiscovery').mockImplementation(() =>
      discover({ locateCommand: () => agent, scanApplications: () => new Map() }),
    );
    vi.spyOn(connections, 'connectedAgentIds').mockReturnValue(new Set(['pi']));

    const registrations: Array<Record<string, unknown>> = [];
    const runner = {
      id: 'runner',
      wake_seq: 0,
      max_concurrent_tasks: 1,
      agent_version: null,
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'this agent does not list its models' },
      },
      accepting_tasks: true,
      launch_profile: { command: null, arguments: [] },
      disconnected_at: null,
      latest_check: null,
    };
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const route = new URL(request.url).pathname;
      if (route === '/v1/organizations/org/api-keys') {
        const body = (await request.json()) as { capabilities: string[] };
        const isRunner = body.capabilities.includes('tasks:run');
        return Response.json({
          id: isRunner ? 'runner-key-id' : 'agent-key-id',
          secretKey: isRunner ? 'sk_runner' : 'sk_agent',
          organizationId: 'org',
          scope: 'org',
        });
      }
      if (route === '/v1/runners/register') {
        registrations.push((await request.json()) as Record<string, unknown>);
        return Response.json({ runner });
      }
      if (route === '/v1/runners/runner/runs/claim') {
        return Response.json({ runs: [], wake_seq: 0 });
      }
      if (route === '/v1/runners/runner/deregister') return Response.json({ ok: true });
      return Response.json({});
    };
    const runtime = {
      env: {
        PATH: process.env['PATH'],
        PROVON_RUNNER_DIR: directory,
      },
      fetchImpl,
      authStore: {
        read: async () => ({
          version: 3,
          activeProfile: 'default',
          profiles: {
            default: {
              apiUrl: 'https://api.example.test',
              organizationId: 'org',
              credential: {
                type: 'user_access',
                accessToken: 'uat_test',
                accessTokenExpiresAt: Date.now() + 3_600_000,
                refreshToken: 'urt_test',
                refreshTokenExpiresAt: Date.now() + 86_400_000,
              },
            },
          },
        }),
      },
    } as unknown as CliRuntime;
    const controller = new AbortController();
    const work = runTaskRunner({ runtime, version: '0.0.0', agentIds: ['pi'] }, controller.signal);
    try {
      await vi.waitFor(() => expect(registrations).toHaveLength(1));
      expect(registrations[0]).toMatchObject({ agent_credential_key_id: 'agent-key-id' });
    } finally {
      controller.abort();
      await work;
    }
    expect(JSON.parse(await readFile(runnerPaths(runtime.env).keys, 'utf8'))).toMatchObject({
      keys: { default: { keyId: 'runner-key-id', agentKeyId: 'agent-key-id' } },
    });
  });

  it('launches two runs on one Agent with isolated project environments', async () => {
    const directory = await tempDir();
    const gate = join(directory, 'release');
    const agent = join(directory, 'claude-test');
    const secondAgent = join(directory, 'claude-second-test');
    await writeFile(
      agent,
      [
        `#!${process.execPath}`,
        "const { existsSync, writeFileSync } = require('node:fs');",
        'const { PROVON_TASK_RUN_ID: run, PROVON_TASK_TRACE_CONFIG: config, PROVON_PROJECT_ID: project, PROVON_ORG_ID: org } = process.env;',
        'if (!run) process.exit(1);',
        `writeFileSync(${JSON.stringify(directory)} + '/' + run, JSON.stringify({ config: JSON.parse(config), project, org }));`,
        `const timer = setInterval(() => { if (existsSync(${JSON.stringify(gate)})) clearInterval(timer); }, 20);`,
      ].join('\n'),
      { mode: 0o700 },
    );
    await writeFile(secondAgent, await readFile(agent, 'utf8'), { mode: 0o700 });
    const discover = agentDiscovery.createAgentDiscovery;
    vi.spyOn(agentDiscovery, 'createAgentDiscovery').mockImplementation(() =>
      discover({ locateCommand: () => agent, scanApplications: () => new Map() }),
    );
    vi.spyOn(connections, 'connectedAgentIds').mockReturnValue(new Set(['claude-code']));

    const controller = new AbortController();
    const held: string[][] = [];
    const completed: string[] = [];
    const candidates = ['a', 'b'].map((label) => ({
      id: `run-${label}`,
      task_id: `task-${label}`,
      project_id: `project-${label}`,
      attempts: 1,
      source_folders: [],
      context_refs: [],
      attachments: [],
      prompt: `Task ${label}`,
      model: null,
      reasoning_effort: null,
      launch_profile: { command: label === 'a' ? agent : secondAgent, arguments: [] },
    }));
    const runner = {
      id: 'runner',
      wake_seq: 1,
      max_concurrent_tasks: 2,
      agent_version: null,
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'model discovery has not completed yet' },
        session_resume: true,
      },
      accepting_tasks: true,
      launch_profile: { command: join(directory, 'not-the-claim-command'), arguments: [] },
      disconnected_at: null,
      latest_check: null,
    };
    const registrations: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const route = new URL(request.url).pathname;
      if (route === '/v1/runners/register') {
        registrations.push((await request.json()) as Record<string, unknown>);
        return Response.json({ runner });
      }
      if (route === '/v1/runners/runner/heartbeat') {
        return Response.json({
          runner,
          cancel_run_ids: [],
          check: null,
          next_heartbeat_ms: 15_000,
        });
      }
      if (route === '/v1/runners/runner/deregister') return Response.json({ ok: true });
      if (route === '/v1/runners/runner/runs/claim') {
        const run = candidates.shift();
        if (run) held.push((await request.json()).held_run_ids);
        return Response.json({ runs: run ? [run] : [], wake_seq: 1 });
      }
      if (route.endsWith('/complete')) completed.push(route);
      return Response.json({});
    };
    const runtime = {
      env: {
        PATH: process.env['PATH'],
        PROVON_RUNNER_DIR: directory,
        PROVON_API_URL: 'https://api.example.test',
        PROVON_API_KEY: 'sk_test',
        PROVON_ORG_ID: 'local-org',
        PROVON_PROJECT_ID: 'stale-project',
      },
      fetchImpl,
      authStore: { read: async () => null },
    } as unknown as CliRuntime;
    const work = runTaskRunner(
      { runtime, version: '0.0.0', agentIds: ['claude-code'] },
      controller.signal,
    );
    try {
      await vi.waitFor(
        async () => {
          const runs = await Promise.all(
            ['a', 'b'].map(async (label) =>
              JSON.parse(await readFile(join(directory, `run-${label}`), 'utf8')),
            ),
          );
          expect(runs).toEqual(
            ['a', 'b'].map((label) => ({
              config: {
                project_id: `project-${label}`,
                api_key: 'sk_test',
                api_url: 'https://api.example.test',
                guard_fail_mode: 'open',
                memory_mode: 'inject',
              },
            })),
          );
        },
        { timeout: 3_000 },
      );
      expect(held).toEqual([[], ['run-a']]);
      await writeFile(gate, '');
      await vi.waitFor(() =>
        expect(completed.sort()).toEqual([
          '/v1/projects/project-a/runners/runner/runs/run-a/complete',
          '/v1/projects/project-b/runners/runner/runs/run-b/complete',
        ]),
      );
      expect(registrations[0]).toMatchObject({ agent_credential_key_id: null });
      expect(registrations.slice(1)).toContainEqual(
        expect.objectContaining({ agent_credential_key_id: null }),
      );
      await vi.waitFor(() => {
        expect(
          registrations.some((entry) => {
            const capabilities = entry['capabilities'] as {
              model_discovery?: { source?: string; reason?: string | null };
            };
            return (
              capabilities.model_discovery?.source === 'fallback' &&
              typeof capabilities.model_discovery.reason === 'string' &&
              capabilities.model_discovery.reason !== 'model discovery has not completed yet'
            );
          }),
        ).toBe(true);
      });
      expect(registrations).toHaveLength(2);
    } finally {
      controller.abort();
      await work;
    }
  }, 8_000);
});

describe('runner setup checks', () => {
  function check(): RunnerCheck {
    return {
      id: 'check-1',
      organization_id: 'org',
      runner_id: 'runner',
      status: 'pending',
      result: null,
      error: null,
      created_at: 1,
      updated_at: 1,
      completed_at: null,
    };
  }

  function recordingApi(checkValue: RunnerCheck) {
    const reports: Array<{
      path: string;
      body: { result: RunnerCheckResult | null; error: string | null };
    }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      reports.push({
        path: new URL(request.url).pathname,
        body: (await request.json()) as {
          result: RunnerCheckResult | null;
          error: string | null;
        },
      });
      return Response.json({ check: checkValue });
    };
    return {
      reports,
      api: new RunnerApi({ apiUrl: 'https://api.example.test', fetchImpl }),
    };
  }

  it.skipIf(process.platform === 'win32')(
    'probes the current launch profile with base args and reports executable, version, and models',
    async () => {
      const directory = await tempDir();
      const command = join(directory, 'setup-agent');
      const invocations = join(directory, 'invocations.jsonl');
      const response = JSON.stringify({
        type: 'control_response',
        response: {
          subtype: 'success',
          response: {
            models: [
              {
                value: 'claude-opus-5-5',
                displayName: 'Opus 5.5',
                supportsEffort: true,
                supportedEffortLevels: ['high'],
              },
            ],
          },
        },
      });
      await writeFile(
        command,
        [
          `#!${process.execPath}`,
          "const { appendFileSync } = require('node:fs');",
          `appendFileSync(${JSON.stringify(invocations)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
          "if (process.argv.includes('--version')) { console.log('2.1.354 (Claude Code)'); } else { console.log(" +
            JSON.stringify(response) +
            '); }',
        ].join('\n'),
        { mode: 0o700 },
      );
      const requested = check();
      const launchProfile = { command, arguments: ['--setting-sources', 'user'] };
      const { api, reports } = recordingApi(requested);
      await runTaskRunnerCheck({
        api,
        token: 'token',
        runnerId: 'runner',
        adapter: dispatchableAgent('claude-code')!,
        discoveredCommand: join(directory, 'unused-discovered-agent'),
        launchProfile,
        check: requested,
        env: process.env,
      });
      expect(reports).toHaveLength(1);
      expect(reports[0]).toEqual({
        path: '/v1/runners/runner/checks/check-1/result',
        body: {
          error: null,
          result: {
            checked_command: command,
            agent_version: '2.1.354',
            models: [
              {
                id: 'claude-opus-5-5',
                label: 'Opus 5.5',
                reasoning_efforts: ['high'],
              },
            ],
            model_source: 'probe',
            model_reason: null,
          },
        },
      });
      const args = (await readFile(invocations, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]);
      expect(args.length).toBeGreaterThan(0);
      expect(args.every((entry) => entry.slice(0, 2).join(' ') === '--setting-sources user')).toBe(
        true,
      );
    },
  );

  it('reports an explicit executable failure without probing the discovered fallback', async () => {
    const directory = await tempDir();
    const missing = join(directory, 'missing-explicit-agent');
    const requested = check();
    const { api, reports } = recordingApi(requested);
    await runTaskRunnerCheck({
      api,
      token: 'token',
      runnerId: 'runner',
      adapter: dispatchableAgent('claude-code')!,
      discoveredCommand: join(directory, 'discovered-fallback-must-not-run'),
      launchProfile: { command: missing, arguments: [] },
      check: requested,
      env: process.env,
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]!.body.result).toBeNull();
    expect(reports[0]!.body.error).toContain(missing);
    expect(reports[0]!.body.error).not.toContain('discovered-fallback-must-not-run');
  });

  it.skipIf(process.platform === 'win32')(
    'dispatches checks asynchronously and deduplicates an in-flight check id',
    async () => {
      const directory = await tempDir();
      const command = join(directory, 'slow-agent');
      const invocations = join(directory, 'slow-invocations.jsonl');
      await writeFile(
        command,
        [
          `#!${process.execPath}`,
          "const { appendFileSync } = require('node:fs');",
          `appendFileSync(${JSON.stringify(invocations)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
          "setTimeout(() => console.log('pi 1.2.3'), 50);",
        ].join('\n'),
        { mode: 0o700 },
      );
      const requested = check();
      const { api, reports } = recordingApi(requested);
      const adapter = dispatchableAgent('pi')!;
      const slot: Parameters<typeof dispatchRunnerCheck>[0] = {
        profileName: 'default',
        organizationId: 'org',
        apiUrl: 'https://api.example.test',
        api,
        token: 'token',
        agentToken: 'agent-token',
        agentKeyId: 'agent-key-id',
        adapter,
        command: join(directory, 'unused-discovered-agent'),
        models: adapter.fallbackModels,
        modelDiscovery: { source: 'fallback', reason: 'this agent does not list its models' },
        agentVersion: null,
        launchProfile: { command, arguments: [] },
        acceptingTasks: true,
        disconnectedAt: null,
        runnerId: 'runner',
        maxConcurrentTasks: 1,
        wakeSeq: 0,
        nextHeartbeatMs: 15_000,
        abort: new AbortController(),
        cancelRun: new Map(),
        inFlightChecks: new Set(),
      };
      dispatchRunnerCheck(
        slot,
        requested,
        process.env,
        () => undefined,
        new AbortController().signal,
      );
      dispatchRunnerCheck(
        slot,
        requested,
        process.env,
        () => undefined,
        new AbortController().signal,
      );
      expect(slot.inFlightChecks).toEqual(new Set(['check-1']));
      await vi.waitFor(() => expect(slot.inFlightChecks.size).toBe(0), { timeout: 3_000 });
      expect(reports).toHaveLength(1);
      expect(reports[0]!.body.result).toMatchObject({
        checked_command: command,
        agent_version: '1.2.3',
        model_source: 'fallback',
        model_reason: 'this agent does not list its models',
      });
      expect((await readFile(invocations, 'utf8')).trim().split('\n')).toHaveLength(1);
    },
  );
});

describe('runnerStateMatchesSelection', () => {
  const state: TaskRunnerState = {
    version: 1,
    deviceId: 'device',
    deviceName: 'device',
    pid: 1,
    entry: 'provon',
    cliVersion: '0.0.0',
    startedAt: 1,
    profiles: {
      default: { organizationId: 'org', runners: { 'claude-code': 'runner-1' } },
    },
  };

  it('matches the same connected agents regardless of key order', () => {
    expect(runnerStateMatchesSelection(state, { default: ['claude-code'] })).toBe(true);
  });

  it('detects newly connected and removed agents', () => {
    expect(runnerStateMatchesSelection(state, { default: ['claude-code', 'codex'] })).toBe(false);
    expect(runnerStateMatchesSelection(state, {})).toBe(false);
  });

  it('does not restart when the desired selection is unknown', () => {
    expect(runnerStateMatchesSelection(state, null)).toBe(true);
  });
});

describe('runnerHeartbeatIntervalMs', () => {
  it('honors a short setup cadence and restores the ordinary server cadence', () => {
    expect(runnerHeartbeatIntervalMs(100, false)).toBe(1_000);
    expect(runnerHeartbeatIntervalMs(15_000, false)).toBe(15_000);
    expect(runnerHeartbeatIntervalMs(15_000, true)).toBe(2_000);
  });
});

describe('taskTelemetryEnvironment', () => {
  it('carries the task project and credentials and keeps memory injection enabled', () => {
    const env = taskTelemetryEnvironment(
      { apiUrl: 'http://127.0.0.1:3001', agentToken: 'sk_test' },
      { task_id: 'task', id: 'run', project_id: 'project' },
    );
    expect(JSON.parse(env['PROVON_TASK_TRACE_CONFIG']!)).toEqual({
      project_id: 'project',
      api_key: 'sk_test',
      api_url: 'http://127.0.0.1:3001',
      guard_fail_mode: 'open',
      memory_mode: 'inject',
    });
  });
});
