import { describe, expect, it } from 'vitest';
import { projectConnectorRecord } from './records.js';
describe('projectConnectorRecord', () => {
  const record = {
    projectId: 'project-1',
    kind: 'gitlab',
    enabled: false,
    status: 'error' as const,
    config: {},
    hasSecret: true,
    lastSyncAt: 10,
    lastError: 'expired',
    createdAt: 1,
    updatedAt: 2,
  };
  it('projects vendor settings without changing persisted status or metadata', () => {
    expect(projectConnectorRecord(record)).toMatchObject({
      ...record,
      config: { instanceUrl: 'https://gitlab.com' },
    });
  });
  it('rejects unsupported API kinds', () => {
    expect(() => projectConnectorRecord({ ...record, kind: 'future-crm' })).toThrow(
      'Unsupported connector',
    );
  });
});
