import type { ConnectedAgentDevice } from '@provon/api/workbench/api-types';
import type { TaskRunnerView } from '@provon/tasks/tasks';
import { describe, expect, it } from 'vitest';
import {
  agentCliLoginCommand,
  agentDevices,
  agentProviderStatus,
  agentSettingsHref,
  connectAgentCommand,
  findAgentProvider,
  hasActiveRunnerChecks,
  launchProfileDraft,
  localStartableAgents,
  modelSourceLabel,
  providerDevices,
} from './agent-settings';

const codex = findAgentProvider('codex')!;
const cursor = findAgentProvider('cursor')!;
const devices: ConnectedAgentDevice[] = [
  {
    id: 'credential-1',
    deviceId: 'device-1',
    deviceName: 'Studio',
    agents: ['cursor', 'codex'],
    lastUsedAt: 1_000,
  },
  {
    id: 'credential-2',
    deviceId: 'device-2',
    deviceName: 'Studio',
    agents: ['cursor'],
    lastUsedAt: null,
  },
];

function runner(online: boolean, overrides: Partial<TaskRunnerView> = {}): TaskRunnerView {
  return {
    id: 'runner',
    organization_id: 'organization',
    device_id: 'runner-device',
    device_name: 'CLI host',
    agent: 'codex',
    agent_version: '1.0',
    status: online ? 'online' : 'offline',
    capabilities: {
      models: [],
      model_discovery: { source: 'fallback', reason: 'Probe unavailable' },
    },
    accepting_tasks: true,
    launch_profile: { command: null, arguments: [] },
    credential_key_id: 'runner-credential',
    disconnected_at: null,
    max_concurrent_tasks: 1,
    wake_seq: 0,
    last_seen_at: 1_000,
    created_at: 1_000,
    updated_at: 1_000,
    online,
    latest_check: null,
    ...overrides,
  };
}

function check(
  status: 'pending' | 'running' | 'completed' | 'failed',
): NonNullable<TaskRunnerView['latest_check']> {
  return {
    id: 'check',
    organization_id: 'organization',
    runner_id: 'runner',
    launch_profile: { command: '/agent', arguments: ['--headless'] },
    status,
    result:
      status === 'completed'
        ? {
            checked_command: '/agent',
            agent_version: '1.0',
            models: [],
            model_source: 'probe',
            model_reason: null,
          }
        : null,
    error: status === 'failed' ? 'Executable not found' : null,
    created_at: 1_000,
    updated_at: 1_000,
    completed_at: status === 'completed' || status === 'failed' ? 2_000 : null,
  };
}

describe('agent settings', () => {
  it('filters device links by provider ID and device id rather than credential key or name', () => {
    expect(providerDevices(devices, 'codex').map(({ deviceId }) => deviceId)).toEqual(['device-1']);
    expect(providerDevices(devices, 'cursor').map(({ deviceId }) => deviceId)).toEqual([
      'device-1',
      'device-2',
    ]);
    expect(agentSettingsHref('team one', 'devices', 'codex')).toBe(
      '/settings/organizations/team%20one/devices?provider=codex',
    );
    expect(findAgentProvider('unknown')).toBeUndefined();
  });

  it('keeps interactive connections, runner availability, and dispatch policy separate', () => {
    const available = agentProviderStatus(codex, [], {
      disabledProviders: [],
      runners: [runner(true)],
    });
    expect(available).toMatchObject({
      active: true,
      configured: true,
      connections: [],
      online: [runner(true)],
      dispatchPaused: false,
    });
    expect(
      agentProviderStatus(codex, devices, {
        disabledProviders: ['codex'],
        runners: [runner(false)],
      }),
    ).toMatchObject({ active: true, enabled: false, dispatchPaused: true, configured: true });
    expect(
      agentProviderStatus(codex, devices, { disabledProviders: [], runners: [] }),
    ).toMatchObject({ active: true, enabled: true, configured: true, dispatchPaused: false });
    expect(agentProviderStatus(codex, devices, null)).toMatchObject({
      enabled: null,
      configured: true,
    });
    expect(agentProviderStatus(cursor, devices, null)).toMatchObject({
      active: true,
      enabled: null,
    });
    expect(agentProviderStatus(cursor, null, null).connections).toBeNull();
  });

  it('aggregates runner-only, desktop-only, and shared physical devices by device id', () => {
    const localRunner = runner(true, {
      id: 'codex-local',
      device_id: 'local',
      device_name: 'Renamed computer',
    });
    const localClaude = runner(false, {
      id: 'claude-local',
      device_id: 'local',
      device_name: 'Renamed computer',
      agent: 'claude-code',
      last_seen_at: 2_000,
    });
    const remote = runner(true, { ...localRunner, id: 'codex-remote', device_id: 'remote' });
    const desktopOnly = {
      ...devices[1]!,
      deviceId: 'desktop-only',
      agents: ['cursor'],
    };
    const localCredential = { ...devices[0]!, deviceId: 'local' };
    const sharedCredential = {
      ...localCredential,
      id: 'another-credential',
      agents: ['claude-code'],
    };
    const groups = agentDevices(
      [localCredential, sharedCredential, desktopOnly],
      [localRunner, remote, localClaude],
      null,
      'local',
    );

    expect(groups.map(({ id }) => id)).toEqual(['local', 'remote', 'desktop-only']);
    expect(groups[0]).toMatchObject({
      name: 'Renamed computer',
      local: true,
      connections: [localCredential, sharedCredential],
      runners: [localClaude, localRunner],
    });
    expect(groups[0]?.agents.map(({ id }) => id)).toEqual(['claude-code', 'codex', 'cursor']);
    expect(groups[1]?.connections).toEqual([]);
    expect(groups[2]?.runners).toEqual([]);
    expect(
      agentDevices([], [remote, localRunner], 'codex', null)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['local', 'remote']);
  });

  it('offers local starts for offline and unregistered headless connections, but not remote or paused agents', () => {
    const localConnection = { ...devices[0]!, deviceId: 'local', agents: ['codex', 'cursor'] };
    const online = runner(true, { device_id: 'local', agent: 'codex' });
    expect(
      localStartableAgents({
        connections: [localConnection],
        runners: [online],
        localDeviceId: 'local',
        locallyConnectedAgents: ['claude-code', 'pi'],
        disabledProviders: ['pi'],
      }),
    ).toEqual(['claude-code']);
    expect(
      localStartableAgents({
        connections: [],
        runners: [runner(false, { device_id: 'local', agent: 'claude-code' })],
        localDeviceId: 'local',
        locallyConnectedAgents: ['claude-code'],
      }),
    ).toEqual(['claude-code']);
    expect(
      localStartableAgents({
        connections: [localConnection],
        runners: [],
        localDeviceId: 'different-device',
      }),
    ).toEqual([]);
  });

  it('accelerates only online pending and running checks', () => {
    expect(hasActiveRunnerChecks([runner(true, { latest_check: check('pending') })])).toBe(true);
    expect(hasActiveRunnerChecks([runner(true, { latest_check: check('running') })])).toBe(true);
    expect(hasActiveRunnerChecks([runner(false, { latest_check: check('pending') })])).toBe(false);
    expect(hasActiveRunnerChecks([runner(true, { latest_check: check('completed') })])).toBe(false);
    expect(hasActiveRunnerChecks([runner(true, { latest_check: check('failed') })])).toBe(false);
  });

  it('uses the domain launch argument formatter and model source labels', () => {
    expect(
      launchProfileDraft({ command: '/agent', arguments: ['--flag', 'two words', ''] }),
    ).toEqual({ command: '/agent', argumentsText: "--flag 'two words' ''" });
    expect(modelSourceLabel('probe')).toBe('Reported by agent');
    expect(modelSourceLabel('fallback')).toBe('Built-in fallback');
  });

  it('builds commands for the selected server, organization, and integration', () => {
    expect(agentCliLoginCommand('https://api.example.test')).toBe(
      "PROVON_API_URL='https://api.example.test' provon auth login",
    );
    expect(connectAgentCommand(codex, 'org_1')).toBe(
      "provon --org 'org_1' hook install --agent codex",
    );
    expect(connectAgentCommand(findAgentProvider('deepseek-harness')!, "team's id")).toBe(
      "provon --org 'team'\\''s id' plugin install dsh",
    );
  });
});
