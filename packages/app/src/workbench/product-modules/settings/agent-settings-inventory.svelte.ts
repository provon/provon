import { apiClient } from '$lib/api/browser-client';
import { ApiError } from '$lib/api/errors';
import {
  createOrganizationTaskRunnerCheck,
  listOrganizationAgentDevices,
  listOrganizationAgentProviders,
  revokeOrganizationAgentDevice,
  setOrganizationAgentProviderEnabled,
  setOrganizationTaskRunnerAccepting,
  updateOrganizationTaskRunnerLaunchProfile,
  type OrganizationAgentProviders,
} from '$lib/api/organizations';
import type { ConnectedAgentDevice } from '@provon/api/workbench/api-types';
import type { TaskRunnerCheck, TaskRunnerView } from '@provon/tasks/tasks';
import { getDesktopHost } from '$lib/desktop-host';
import { hasActiveRunnerChecks } from './agent-settings';

class InventoryRead<T> {
  data = $state.raw<T | null>(null);
  pending = $state(false);
  failed = $state(false);
  checkedAt = $state<number | null>(null);
  private request: AbortController | null = null;

  constructor(private readonly load: (signal: AbortSignal) => Promise<T>) {}

  async refresh(replace = false): Promise<T | null> {
    if (this.request && !replace) return null;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    this.pending = true;
    try {
      const data = await this.load(request.signal);
      if (request.signal.aborted) return null;
      this.data = data;
      this.checkedAt = Date.now();
      this.failed = false;
      return data;
    } catch {
      if (!request.signal.aborted) this.failed = true;
      return null;
    } finally {
      if (this.request === request) {
        this.request = null;
        this.pending = false;
      }
    }
  }
}

export class AgentSettingsInventory {
  readonly devices: InventoryRead<ConnectedAgentDevice[]>;
  readonly providers: InventoryRead<OrganizationAgentProviders>;
  savingProvider = $state<string | null>(null);
  savingRunner = $state<string | null>(null);
  savingLaunchProfile = $state<string | null>(null);
  checkingRunner = $state<string | null>(null);
  disconnectingDevice = $state<string | null>(null);
  localDeviceId = $state<string | null>(null);
  localConnectedAgents = $state<string[]>([]);
  startingRunner = $state(false);
  stoppingRunner = $state(false);

  constructor(private readonly organizationId: string) {
    this.devices = new InventoryRead(async (signal) => {
      const result = await listOrganizationAgentDevices(apiClient, organizationId, signal);
      return result.devices;
    });
    this.providers = new InventoryRead((signal) =>
      listOrganizationAgentProviders(apiClient, organizationId, signal),
    );
  }

  watch(): () => void {
    this.refresh();
    void this.readLocalDevice();
    let lastRefresh = Date.now();
    const update = (force = false) => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      const activeCheck = hasActiveRunnerChecks(this.providers.data?.runners ?? []);
      if (!force && !activeCheck && now - lastRefresh < 30_000) return;
      lastRefresh = now;
      this.refresh();
    };
    const visibility = () => update(true);
    const focus = () => {
      update(true);
      void this.readLocalDevice();
    };
    const unsubscribe = getDesktopHost()?.onAgentConnectionsChanged?.(() => {
      this.refresh(true);
      void this.readLocalDevice();
    });
    const timer = window.setInterval(() => update(), 2_000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', focus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', focus);
      unsubscribe?.();
    };
  }

  refresh(replace = false): void {
    void this.devices.refresh(replace);
    void this.providers.refresh(replace);
  }

  private async readLocalDevice(): Promise<string | null> {
    const host = getDesktopHost();
    try {
      const device = await host?.taskRunner?.device();
      this.localDeviceId = device?.deviceId ?? null;
    } catch {
      this.localDeviceId = null;
    }
    try {
      const connections = await host?.agentConnections?.();
      this.localConnectedAgents = [
        ...new Set(
          (connections ?? [])
            .filter((connection) => connection.organizationId === this.organizationId)
            .map((connection) => connection.agent),
        ),
      ];
    } catch {
      this.localConnectedAgents = [];
    }
    return this.localDeviceId;
  }

  async startLocalRunner(agents: readonly string[]): Promise<boolean> {
    const runner = getDesktopHost()?.taskRunner;
    if (!runner || this.startingRunner || !agents.length) return false;
    this.startingRunner = true;
    try {
      await runner.start();
      const deviceId = await this.readLocalDevice();
      for (let attempt = 0; attempt < 5; attempt++) {
        const report = await this.providers.refresh(true);
        if (
          report &&
          deviceId &&
          agents.every(
            (agent) =>
              !report.disabledProviders.includes(agent) &&
              report.runners.some(
                (entry) => entry.device_id === deviceId && entry.agent === agent && entry.online,
              ),
          )
        )
          return true;
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
      return false;
    } finally {
      this.startingRunner = false;
    }
  }

  async stopLocalRunner(): Promise<void> {
    const runner = getDesktopHost()?.taskRunner;
    if (!runner?.stop || this.stoppingRunner) return;
    this.stoppingRunner = true;
    try {
      await runner.stop();
      await this.providers.refresh(true);
    } finally {
      this.stoppingRunner = false;
    }
  }

  async setDispatch(provider: string, enabled: boolean): Promise<void> {
    this.savingProvider = provider;
    try {
      await setOrganizationAgentProviderEnabled(apiClient, this.organizationId, provider, enabled);
      const data = this.providers.data;
      if (data) {
        const disabled = new Set(data.disabledProviders);
        if (enabled) disabled.delete(provider);
        else disabled.add(provider);
        this.providers.data = { ...data, disabledProviders: [...disabled] };
      }
      void this.providers.refresh(true);
    } finally {
      this.savingProvider = null;
    }
  }

  private updateRunner(runnerId: string, update: Partial<TaskRunnerView>): void {
    const data = this.providers.data;
    if (!data) return;
    const index = data.runners.findIndex((runner) => runner.id === runnerId);
    if (index === -1) return;
    const runners = [...data.runners];
    runners[index] = { ...runners[index]!, ...update };
    this.providers.data = { ...data, runners };
  }

  async setRunnerAccepting(runnerId: string, acceptingTasks: boolean): Promise<void> {
    this.savingRunner = runnerId;
    try {
      await setOrganizationTaskRunnerAccepting(
        apiClient,
        this.organizationId,
        runnerId,
        acceptingTasks,
      );
      this.updateRunner(runnerId, { accepting_tasks: acceptingTasks });
      void this.providers.refresh(true);
    } finally {
      this.savingRunner = null;
    }
  }

  async saveLaunchProfile(
    runnerId: string,
    input: { command: string | null; arguments_text: string },
  ): Promise<TaskRunnerView | null> {
    this.savingLaunchProfile = runnerId;
    try {
      await updateOrganizationTaskRunnerLaunchProfile(
        apiClient,
        this.organizationId,
        runnerId,
        input,
      );
      const report = await this.providers.refresh(true);
      return report?.runners.find((runner) => runner.id === runnerId) ?? null;
    } finally {
      this.savingLaunchProfile = null;
    }
  }

  async checkRunnerSetup(runnerId: string): Promise<TaskRunnerCheck> {
    this.checkingRunner = runnerId;
    try {
      const result = await createOrganizationTaskRunnerCheck(
        apiClient,
        this.organizationId,
        runnerId,
      );
      this.updateRunner(runnerId, { latest_check: result.check });
      void this.providers.refresh(true);
      return result.check;
    } finally {
      this.checkingRunner = null;
    }
  }

  async disconnect(deviceId: string): Promise<void> {
    this.disconnectingDevice = deviceId;
    try {
      try {
        await revokeOrganizationAgentDevice(apiClient, this.organizationId, deviceId);
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'AGENT_DEVICE_NOT_FOUND') throw error;
      }
      this.devices.data =
        this.devices.data?.filter((device) => device.deviceId !== deviceId) ?? null;
      const providers = this.providers.data;
      if (providers) {
        this.providers.data = {
          ...providers,
          runners: providers.runners.filter((runner) => runner.device_id !== deviceId),
        };
      }
      await Promise.all([this.devices.refresh(true), this.providers.refresh(true)]);
    } finally {
      this.disconnectingDevice = null;
    }
  }
}
