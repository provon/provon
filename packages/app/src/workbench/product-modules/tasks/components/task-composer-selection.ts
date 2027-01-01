import type { TaskRunnerModelOption, TaskRunnerView, TaskRunSelection } from '@provon/tasks/tasks';

export const LOCAL_TASK_DEVICE_KEY = 'local';

export interface TaskDeviceOption {
  key: string;
  deviceId: string | null;
  label: string;
  deviceName: string | null;
  local: boolean;
  online: boolean;
  runners: TaskRunnerView[];
}

export function taskDeviceOptions(
  runners: readonly TaskRunnerView[],
  localDevice: { deviceId: string | null; deviceName: string | null } | null,
): TaskDeviceOption[] {
  const groups = new Map<string, TaskDeviceOption>();
  for (const runner of runners) {
    const existing = groups.get(runner.device_id);
    if (existing) {
      existing.runners.push(runner);
      existing.online ||= runner.online;
      continue;
    }
    groups.set(runner.device_id, {
      key: `device:${runner.device_id}`,
      deviceId: runner.device_id,
      label: runner.device_name,
      deviceName: runner.device_name,
      local: false,
      online: runner.online,
      runners: [runner],
    });
  }
  const devices = [...groups.values()].sort((a, b) => Number(b.online) - Number(a.online));
  for (const device of devices) {
    device.runners.sort((a, b) => Number(b.online) - Number(a.online));
  }
  if (!localDevice) return devices;

  const localGroup = localDevice.deviceId ? groups.get(localDevice.deviceId) : undefined;
  const devicesWithoutLocal = devices.filter((device) => device !== localGroup);
  return [
    {
      key: LOCAL_TASK_DEVICE_KEY,
      deviceId: localDevice.deviceId,
      label: 'This computer',
      deviceName: localDevice.deviceName ?? localGroup?.deviceName ?? null,
      local: true,
      online: localGroup?.online ?? false,
      runners: localGroup?.runners ?? [],
    },
    ...devicesWithoutLocal,
  ];
}

export function defaultTaskDeviceKey(
  devices: readonly TaskDeviceOption[],
  preferredKey: string,
): string {
  const preferred = devices.find((device) => device.key === preferredKey);
  if (preferred) return preferred.key;
  const local = devices.find((device) => device.local);
  if (local) return local.key;
  const online = devices.find((device) => device.online && device.runners.length > 0);
  if (online) return online.key;
  return devices.find((device) => device.runners.length > 0)?.key ?? devices[0]?.key ?? '';
}

export function defaultTaskAgent(
  runners: readonly TaskRunnerView[],
  preferredAgent: string,
): string {
  if (runners.some((runner) => runner.agent === preferredAgent)) return preferredAgent;
  return runners.find((runner) => runner.online)?.agent ?? runners[0]?.agent ?? '';
}

export function defaultTaskModel(
  models: readonly TaskRunnerModelOption[],
  preferredModel: string,
): TaskRunnerModelOption | null {
  return models.find((model) => model.id === preferredModel) ?? models[0] ?? null;
}

type TaskRunModelOption = Omit<TaskRunnerModelOption, 'id'> & { id: string | null };

export function taskRunModelOptions(
  runner: TaskRunnerView | undefined,
  allowDefaults: boolean,
): readonly TaskRunModelOption[] {
  const models = runner?.capabilities.models ?? [];
  return allowDefaults
    ? [{ id: null, label: 'Default', reasoning_efforts: [] }, ...models]
    : models;
}

export function taskModelSelection(
  runnerId: string,
  model: TaskRunModelOption | null | undefined,
  preferredEffort: string | null,
  allowDefaults = false,
): TaskRunSelection {
  const efforts = model?.reasoning_efforts ?? [];
  let reasoningEffort = allowDefaults ? null : (efforts[0] ?? null);
  if (preferredEffort && efforts.includes(preferredEffort)) reasoningEffort = preferredEffort;
  return {
    runner_id: runnerId,
    model: model?.id ?? null,
    reasoning_effort: reasoningEffort,
  };
}
