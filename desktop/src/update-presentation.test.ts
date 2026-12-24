import { describe, expect, it } from 'vitest';
import { presentUpdateState, updateFailureKind } from './update-presentation.js';
import type { UpdateState } from './update-state.js';

describe('presentUpdateState', () => {
  it('exposes phase, version and floored percent without raw diagnostics', () => {
    const state: UpdateState = {
      phase: 'downloading',
      version: '0.2.0',
      percent: 42.9,
      message: 'raw network failure',
      technicalDetails: '/tmp/Provon.zip',
    };
    expect(presentUpdateState(state)).toEqual({
      phase: 'downloading',
      version: '0.2.0',
      percent: 42,
    });
    expect(presentUpdateState({ phase: 'idle' })).toEqual({ phase: 'idle' });
  });

  it('includes a classified failure only for error states', () => {
    expect(
      presentUpdateState({
        phase: 'error',
        version: '0.2.0',
        failedOperation: 'check',
        checkFailure: 'unavailable',
        message: 'Updates are not available in this build of Provon.',
      }),
    ).toEqual({ phase: 'error', version: '0.2.0', failure: 'unavailable' });
    expect(presentUpdateState({ phase: 'available', version: '0.2.0' })).toEqual({
      phase: 'available',
      version: '0.2.0',
    });
  });
});

describe('updateFailureKind', () => {
  it('classifies download failures before network detection', () => {
    const base = { phase: 'error' as const, failedOperation: 'download' as const };
    expect(updateFailureKind({ ...base, downloadFailure: 'space' })).toBe('download-space');
    expect(updateFailureKind({ ...base, downloadFailure: 'permission' })).toBe(
      'download-permission',
    );
    expect(updateFailureKind({ ...base, downloadFailure: 'busy' })).toBe('download-busy');
    expect(updateFailureKind({ ...base, message: 'net::ERR_CONNECTION_RESET' })).toBe(
      'download-network',
    );
    expect(updateFailureKind({ ...base, message: 'boom' })).toBe('download');
  });

  it('classifies install, preparation and check failures', () => {
    expect(
      updateFailureKind({
        phase: 'error',
        failedOperation: 'install',
        preparationFailure: 'fullscreen-timeout',
        message: 'timeout',
      }),
    ).toBe('fullscreen-timeout');
    expect(
      updateFailureKind({ phase: 'error', failedOperation: 'install', message: 'ETIMEDOUT' }),
    ).toBe('install-network');
    expect(updateFailureKind({ phase: 'error', failedOperation: 'install', message: 'boom' })).toBe(
      'install',
    );
    expect(
      updateFailureKind({
        phase: 'error',
        failedOperation: 'check',
        checkFailure: 'unavailable',
        message: 'not available',
      }),
    ).toBe('unavailable');
    expect(
      updateFailureKind({
        phase: 'error',
        failedOperation: 'check',
        message: 'net::ERR_INTERNET_DISCONNECTED',
      }),
    ).toBe('check-network');
    expect(updateFailureKind({ phase: 'error', failedOperation: 'check', message: 'boom' })).toBe(
      'check',
    );
  });
});
