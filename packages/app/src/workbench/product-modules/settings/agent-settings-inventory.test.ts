import type { ConnectedAgentDevice } from '@provon/api/workbench/api-types';
import type { TaskRunnerView } from '@provon/tasks/tasks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createOrganizationTaskRunnerCheck,
  listOrganizationAgentDevices,
  listOrganizationAgentProviders,
  revokeOrganizationAgentDevice,
  setOrganizationAgentProviderEnabled,
  setOrganizationTaskRunnerAccepting,
  updateOrganizationTaskRunnerLaunchProfile,
} from '$lib/api/organizations';
import { getDesktopHost } from '$lib/desktop-host';
import { AgentSettingsInventory } from './agent-settings-inventory.svelte';

vi.mock('$lib/api/browser-client', () => ({ apiClient: {} }));
vi.mock('$lib/desktop-host', () => ({ getDesktopHost: vi.fn() }));
vi.mock('$lib/api/organizations', () => ({
  createOrganizationTaskRunnerCheck: vi.fn(),
  listOrganizationAgentDevices: vi.fn(),
  listOrganizationAgentProviders: vi.fn(),
  revokeOrganizationAgentDevice: vi.fn(),
  setOrganizationAgentProviderEnabled: vi.fn(),
  setOrganizationTaskRunnerAccepting: vi.fn(),
  updateOrganizationTaskRunnerLaunchProfile: vi.fn(),
}));

const studio: ConnectedAgentDevice = {
  id: 'credential-studio',
  deviceId: 'studio',
  deviceName: 'Studio',
  agents: ['codex'],
  lastUsedAt: 1_000,
};

function runner(overrides: Partial<TaskRunnerView> = {}): TaskRunnerView {
  return {
    id: 'runner-codex',
    device_id: 'studio',
    device_name: 'Studio',
    organization_id: 'organization',
    agent: 'codex',
    agent_version: null,
    status: 'online',
    capabilities: {
      models: [],
      model_discovery: { source: 'fallback', reason: null },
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
    online: true,
    latest_check: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => vi.useRealTimers());

describe('agent settings inventory', () => {
  it('keeps the device report when refreshing devices fails independently of runners', async () => {
    vi.mocked(listOrganizationAgentDevices)
      .mockResolvedValueOnce({ devices: [studio] })
      .mockRejectedValueOnce(new Error('Offline'));
    vi.mocked(listOrganizationAgentProviders).mockResolvedValue({
      disabledProviders: [],
      runners: [],
    });
    const inventory = new AgentSettingsInventory('organization');

    await inventory.devices.refresh();
    await Promise.all([inventory.devices.refresh(), inventory.providers.refresh()]);

    expect(inventory.devices.data).toEqual([studio]);
    expect(inventory.devices.failed).toBe(true);
    expect(inventory.providers.failed).toBe(false);
    expect(inventory.providers.data?.runners).toEqual([]);
  });

  it('disconnects by device id, aborts stale reads, and refreshes devices and runners', async () => {
    const stale = Promise.withResolvers<{ devices: ConnectedAgentDevice[] }>();
    const local = runner();
    const remote = runner({ id: 'remote', device_id: 'remote' });
    const list = vi.mocked(listOrganizationAgentDevices);
    list
      .mockResolvedValueOnce({ devices: [studio] })
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ devices: [] });
    vi.mocked(listOrganizationAgentProviders)
      .mockResolvedValueOnce({ disabledProviders: [], runners: [local, remote] })
      .mockResolvedValueOnce({ disabledProviders: [], runners: [remote] });
    vi.mocked(revokeOrganizationAgentDevice).mockResolvedValue(undefined);
    const inventory = new AgentSettingsInventory('organization');

    await inventory.devices.refresh();
    await inventory.providers.refresh();
    const refreshing = inventory.devices.refresh();
    await inventory.disconnect(studio.deviceId);
    stale.resolve({ devices: [studio] });
    await refreshing;

    expect(revokeOrganizationAgentDevice).toHaveBeenCalledWith({}, 'organization', 'studio');
    expect(list.mock.calls[1]?.[2].aborted).toBe(true);
    expect(inventory.devices.data).toEqual([]);
    expect(inventory.providers.data?.runners).toEqual([remote]);
    expect(inventory.disconnectingDevice).toBeNull();
  });

  it('keeps the dispatch setting when a stale read finishes after saving', async () => {
    const stale = Promise.withResolvers<{
      disabledProviders: string[];
      runners: TaskRunnerView[];
    }>();
    const list = vi.mocked(listOrganizationAgentProviders);
    list
      .mockResolvedValueOnce({ disabledProviders: [], runners: [] })
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ disabledProviders: ['codex'], runners: [] });
    vi.mocked(setOrganizationAgentProviderEnabled).mockResolvedValue(undefined);
    const inventory = new AgentSettingsInventory('organization');

    await inventory.providers.refresh();
    const refreshing = inventory.providers.refresh();
    await inventory.setDispatch('codex', false);
    stale.resolve({ disabledProviders: [], runners: [] });
    await refreshing;

    expect(setOrganizationAgentProviderEnabled).toHaveBeenCalledWith(
      {},
      'organization',
      'codex',
      false,
    );
    expect(list.mock.calls[1]?.[2].aborted).toBe(true);
    expect(inventory.providers.data?.disabledProviders).toEqual(['codex']);
    expect(inventory.savingProvider).toBeNull();
  });

  it('updates runner acceptance without changing provider-wide dispatch', async () => {
    const current = runner();
    vi.mocked(listOrganizationAgentProviders)
      .mockResolvedValueOnce({ disabledProviders: ['pi'], runners: [current] })
      .mockResolvedValueOnce({
        disabledProviders: ['pi'],
        runners: [{ ...current, accepting_tasks: false }],
      });
    vi.mocked(setOrganizationTaskRunnerAccepting).mockResolvedValue(undefined);
    const inventory = new AgentSettingsInventory('organization');
    await inventory.providers.refresh();

    await inventory.setRunnerAccepting(current.id, false);

    expect(setOrganizationTaskRunnerAccepting).toHaveBeenCalledWith(
      {},
      'organization',
      current.id,
      false,
    );
    expect(inventory.providers.data).toMatchObject({
      disabledProviders: ['pi'],
      runners: [{ id: current.id, accepting_tasks: false }],
    });
    expect(setOrganizationAgentProviderEnabled).not.toHaveBeenCalled();
  });

  it('saves raw argument text and returns the refreshed server launch profile', async () => {
    const current = runner();
    const updated = runner({
      launch_profile: { command: '/opt/agent', arguments: ['--label', 'two words'] },
    });
    vi.mocked(listOrganizationAgentProviders)
      .mockResolvedValueOnce({ disabledProviders: [], runners: [current] })
      .mockResolvedValueOnce({ disabledProviders: [], runners: [updated] });
    vi.mocked(updateOrganizationTaskRunnerLaunchProfile).mockResolvedValue(undefined);
    const inventory = new AgentSettingsInventory('organization');
    await inventory.providers.refresh();
    const argumentsText = "  --label 'two words'  ";

    const result = await inventory.saveLaunchProfile(current.id, {
      command: '/opt/agent',
      arguments_text: argumentsText,
    });

    expect(updateOrganizationTaskRunnerLaunchProfile).toHaveBeenCalledWith(
      {},
      'organization',
      current.id,
      { command: '/opt/agent', arguments_text: argumentsText },
    );
    expect(result).toEqual(updated);
    expect(inventory.providers.data?.runners[0]?.launch_profile).toEqual(updated.launch_profile);
  });

  it('starts a runner setup check without using task APIs and keeps the returned check visible', async () => {
    const current = runner();
    const check: NonNullable<TaskRunnerView['latest_check']> = {
      id: 'check-1',
      organization_id: 'organization',
      runner_id: current.id,
      launch_profile: current.launch_profile,
      status: 'pending',
      result: null,
      error: null,
      created_at: 1_000,
      updated_at: 1_000,
      completed_at: null,
    };
    vi.mocked(listOrganizationAgentProviders)
      .mockResolvedValueOnce({ disabledProviders: [], runners: [current] })
      .mockResolvedValueOnce({
        disabledProviders: [],
        runners: [{ ...current, latest_check: check }],
      });
    vi.mocked(createOrganizationTaskRunnerCheck).mockResolvedValue({ check });
    const inventory = new AgentSettingsInventory('organization');
    await inventory.providers.refresh();

    await expect(inventory.checkRunnerSetup(current.id)).resolves.toEqual(check);

    expect(createOrganizationTaskRunnerCheck).toHaveBeenCalledWith({}, 'organization', current.id);
    expect(inventory.providers.data?.runners[0]?.latest_check).toEqual(check);
    expect(inventory.checkingRunner).toBeNull();
  });

  it('waits for every requested provider to be online on this computer after starting', async () => {
    vi.useFakeTimers();
    const start = vi.fn().mockResolvedValue(undefined);
    const device = vi.fn().mockResolvedValue({ deviceId: 'local', deviceName: 'Studio' });
    vi.mocked(getDesktopHost).mockReturnValue({
      platform: 'darwin',
      openAgentManager: vi.fn(),
      taskRunner: { start, device },
    });
    const local = runner({ device_id: 'local' });
    const list = vi
      .mocked(listOrganizationAgentProviders)
      .mockResolvedValueOnce({
        disabledProviders: [],
        runners: [
          { ...local, device_id: 'remote' },
          { ...local, agent: 'claude-code' },
        ],
      })
      .mockResolvedValueOnce({ disabledProviders: [], runners: [local] })
      .mockResolvedValueOnce({
        disabledProviders: ['codex'],
        runners: [local, { ...local, agent: 'claude-code' }],
      })
      .mockResolvedValueOnce({
        disabledProviders: [],
        runners: [local, { ...local, agent: 'claude-code' }],
      });
    const inventory = new AgentSettingsInventory('organization');

    const starting = inventory.startLocalRunner(['codex', 'claude-code']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(inventory.startingRunner).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await starting).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    expect(list).toHaveBeenCalledTimes(4);
    expect(inventory.localDeviceId).toBe('local');
    expect(inventory.startingRunner).toBe(false);
  });

  it('stops the local runner and refreshes its reported status', async () => {
    const stop = vi.fn().mockResolvedValue(undefined);
    const device = vi.fn().mockResolvedValue({ deviceId: 'local', deviceName: 'Studio' });
    vi.mocked(getDesktopHost).mockReturnValue({
      platform: 'darwin',
      openAgentManager: vi.fn(),
      taskRunner: { start: vi.fn(), stop, device },
    });
    vi.mocked(listOrganizationAgentProviders).mockResolvedValue({
      disabledProviders: [],
      runners: [runner({ online: false, status: 'offline' })],
    });
    const inventory = new AgentSettingsInventory('organization');

    await inventory.stopLocalRunner();

    expect(stop).toHaveBeenCalledOnce();
    expect(listOrganizationAgentProviders).toHaveBeenCalledOnce();
    expect(inventory.providers.data?.runners[0]?.online).toBe(false);
    expect(inventory.stoppingRunner).toBe(false);
  });
});
