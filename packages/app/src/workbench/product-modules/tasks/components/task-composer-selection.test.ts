import { describe, expect, it } from 'vitest';
import type { TaskRunnerView } from '@provon/tasks/tasks';
import {
  defaultTaskAgent,
  defaultTaskDeviceKey,
  defaultTaskModel,
  taskDeviceOptions,
  taskModelSelection,
  taskRunModelOptions,
} from './task-composer-selection';

function runner(deviceId: string, agent: string, online: boolean): TaskRunnerView {
  return {
    id: `${deviceId}-${agent}`,
    organization_id: 'org-1',
    device_id: deviceId,
    device_name: deviceId === 'local-1' ? 'MacBook Pro' : 'Build Studio',
    agent,
    agent_version: '1.0.0',
    status: online ? 'online' : 'offline',
    capabilities: {
      models: [],
      model_discovery: { source: 'fallback', reason: null },
    },
    accepting_tasks: true,
    launch_profile: { command: null, arguments: [] },
    credential_key_id: `${deviceId}-${agent}-credential`,
    disconnected_at: null,
    max_concurrent_tasks: 1,
    wake_seq: 0,
    last_seen_at: 1,
    created_at: 1,
    updated_at: 1,
    online,
    latest_check: null,
  };
}

const runners = [
  runner('local-1', 'codex', false),
  runner('local-1', 'claude-code', true),
  runner('remote-1', 'codex', true),
];

describe('taskDeviceOptions', () => {
  it('groups agents by device and folds the local registration into This computer', () => {
    const devices = taskDeviceOptions(runners, { deviceId: 'local-1', deviceName: 'MacBook Pro' });

    expect(devices).toHaveLength(2);
    expect(devices[0]).toMatchObject({
      key: 'local',
      deviceId: 'local-1',
      label: 'This computer',
      online: true,
    });
    expect(devices[0]?.runners.map((runner) => runner.agent)).toEqual(['claude-code', 'codex']);
    expect(devices[1]?.deviceId).toBe('remote-1');
  });

  it('keeps an unregistered local device separate from remote devices', () => {
    const devices = taskDeviceOptions(runners.slice(2), { deviceId: null, deviceName: null });
    expect(devices.map((device) => device.label)).toEqual(['This computer', 'Build Studio']);
    expect(devices[0]?.runners).toEqual([]);
    expect(defaultTaskDeviceKey(devices, '')).toBe('local');
  });
});

describe('defaultTaskDeviceKey', () => {
  it('prefers the configured local device when no choice was remembered', () => {
    const devices = taskDeviceOptions(runners, { deviceId: 'local-1', deviceName: null });
    expect(defaultTaskDeviceKey(devices, '')).toBe('local');
  });

  it('uses an online device outside Desktop and preserves an explicit offline choice', () => {
    const devices = taskDeviceOptions(
      runners.filter((runner) => runner.agent === 'codex'),
      null,
    );
    expect(defaultTaskDeviceKey(devices, '')).toBe('device:remote-1');
    expect(defaultTaskDeviceKey(devices, 'device:local-1')).toBe('device:local-1');
  });
});

describe('defaultTaskAgent', () => {
  it('prefers an online agent but preserves the chosen agent', () => {
    expect(defaultTaskAgent(runners.slice(0, 2), '')).toBe('claude-code');
    expect(defaultTaskAgent(runners.slice(0, 2), 'codex')).toBe('codex');
  });
});

describe('defaultTaskModel', () => {
  const models = [
    { id: 'sonnet', label: 'Sonnet', reasoning_efforts: [] },
    { id: 'opus', label: 'Opus', reasoning_efforts: [] },
  ];

  it('preserves an available model and resolves blank or stale choices to a concrete model', () => {
    expect(defaultTaskModel(models, 'opus')).toBe(models[1]);
    expect(defaultTaskModel(models, '')).toBe(models[0]);
    expect(defaultTaskModel(models, 'retired-model')).toBe(models[0]);
  });

  it('returns no selection when the runner advertises no models', () => {
    expect(defaultTaskModel([], '')).toBeNull();
  });
});

describe('taskModelSelection', () => {
  const model = {
    id: 'gpt-5.1-codex',
    label: 'GPT-5.1 Codex',
    reasoning_efforts: ['low', 'medium', 'high'],
  };

  it('includes the model and supported effort in the run selection', () => {
    expect(taskModelSelection('runner-1', model, 'high')).toEqual({
      runner_id: 'runner-1',
      model: model.id,
      reasoning_effort: 'high',
    });
  });

  it('uses an advertised effort for new tasks and allows the agent default for follow-ups', () => {
    expect(taskModelSelection('runner-1', model, null).reasoning_effort).toBe('low');
    expect(taskModelSelection('runner-1', model, 'xhigh').reasoning_effort).toBe('low');
    expect(taskModelSelection('runner-1', model, 'xhigh', true).reasoning_effort).toBeNull();
    expect(
      taskModelSelection('runner-1', { ...model, reasoning_efforts: [] }, null).reasoning_effort,
    ).toBeNull();
  });

  it('clears model-specific effort when switching to an agent default', () => {
    const candidate = {
      ...runners[0]!,
      capabilities: { ...runners[0]!.capabilities, models: [model] },
    };
    expect(taskRunModelOptions(candidate, false)).toEqual([model]);
    const [defaultModel, ...advertised] = taskRunModelOptions(candidate, true);
    expect(advertised).toEqual([model]);
    expect(taskModelSelection(candidate.id, defaultModel, 'high', true)).toEqual({
      runner_id: candidate.id,
      model: null,
      reasoning_effort: null,
    });
  });
});
