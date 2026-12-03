import { describe, expect, it } from 'vitest';
import { readTelemetryQueueNames, resolveTelemetryQueueRole } from './names.js';

const names = {
  ingest: 'blue-input',
  'gateway-telemetry': 'blue-events',
  'telemetry-summary': 'blue-summary',
};
const env = { PROVON_TELEMETRY_QUEUE_NAMES: JSON.stringify(names) };

describe('deployment queue role mapping', () => {
  it('routes arbitrary physical names without depending on demo or SaaS prefixes', () => {
    expect(readTelemetryQueueNames(env)).toEqual(names);
    expect(resolveTelemetryQueueRole('blue-input', env)).toBe('ingest');
    expect(resolveTelemetryQueueRole('blue-events', env)).toBe('gateway-telemetry');
    expect(resolveTelemetryQueueRole('blue-summary', env)).toBe('telemetry-summary');
    expect(resolveTelemetryQueueRole('provon-demo-ingest', env)).toBeUndefined();
  });
  it.each([
    undefined,
    '',
    'null',
    '[]',
    '{}',
    'not-json',
    JSON.stringify({ ...names, ingest: '' }),
    JSON.stringify({ ...names, ingest: names['gateway-telemetry'] }),
    JSON.stringify({ ...names, unexpected: 'another' }),
  ])('rejects incomplete or ambiguous mapping %s', (value) => {
    expect(() => readTelemetryQueueNames({ PROVON_TELEMETRY_QUEUE_NAMES: value })).toThrow(
      'PROVON_TELEMETRY_QUEUE_NAMES',
    );
  });
});
