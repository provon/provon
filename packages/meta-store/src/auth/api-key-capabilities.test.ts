import { describe, expect, it } from 'vitest';
import { DEFAULT_PROJECT_API_KEY_CAPABILITIES } from '@provon/auth/credentials/api-key-capabilities';
import { normalizeProjectApiKeyCapabilities } from './api-key-capabilities.js';

describe('normalizeProjectApiKeyCapabilities', () => {
  it('uses defaults only when capabilities are absent', () => {
    expect(normalizeProjectApiKeyCapabilities(undefined)).toEqual(
      DEFAULT_PROJECT_API_KEY_CAPABILITIES,
    );
  });

  it('preserves an explicit empty capability set', () => {
    expect(normalizeProjectApiKeyCapabilities([])).toEqual([]);
  });

  it('fails closed when any capability is invalid', () => {
    expect(normalizeProjectApiKeyCapabilities(['telemetry:ingest', 'system:admin'])).toEqual([]);
  });

  it('deduplicates valid capabilities', () => {
    expect(normalizeProjectApiKeyCapabilities(['telemetry:ingest', 'telemetry:ingest'])).toEqual([
      'telemetry:ingest',
    ]);
  });
});
