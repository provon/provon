import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTraceConfig, traceConfigElements } from './identity.js';
import { CONFIG_ENV } from '../merge.js';
import { TASK_TRACE_CONFIG_ENV } from '@provon/observability/trace/task-telemetry';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('loadTraceConfig task runner override', () => {
  it('prefers PROVON_TASK_TRACE_CONFIG over install-time PROVON_TRACE_CONFIG', () => {
    vi.stubEnv(
      CONFIG_ENV,
      JSON.stringify([
        { project_id: 'stale-project', api_key: 'old-key', api_url: 'https://old-api.test' },
        { project_id: 'other-project', api_key: 'other-key' },
      ]),
    );
    vi.stubEnv(
      TASK_TRACE_CONFIG_ENV,
      JSON.stringify({
        project_id: 'task-project',
        api_key: 'runner-key',
        api_url: 'https://task-api.test',
      }),
    );

    const loaded = loadTraceConfig();
    expect(loaded.status).toBe('valid');
    expect(loaded.targets).toHaveLength(1);
    expect(loaded.targets[0]).toMatchObject({
      projectId: 'task-project',
      apiKey: 'runner-key',
      apiUrl: 'https://task-api.test',
      otelUrl: 'https://task-api.test/v1',
    });
    expect(traceConfigElements()[0]?.projectId).toBe('task-project');
  });

  it('uses install-time PROVON_TRACE_CONFIG when no task override is present', () => {
    vi.stubEnv(TASK_TRACE_CONFIG_ENV, '');
    vi.stubEnv(
      CONFIG_ENV,
      JSON.stringify({ project_id: 'installed-project', api_key: 'installed-key' }),
    );

    expect(traceConfigElements().map((target) => target.projectId)).toEqual(['installed-project']);
  });
});
