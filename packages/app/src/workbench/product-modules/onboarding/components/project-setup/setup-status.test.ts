import { describe, expect, it } from 'vitest';
import {
  apiKeySetupCheck,
  setupCheckTone,
  setupStatusSummary,
  type SetupCheck,
} from './setup-status';

describe('setup status checks', () => {
  it('maps project API key presence to a setup check', () => {
    expect(apiKeySetupCheck(null)).toEqual({
      id: 'api-key',
      label: 'API key',
      status: 'checking',
    });
    expect(apiKeySetupCheck('')).toEqual({ id: 'api-key', label: 'API key', status: 'missing' });
    const action = { label: 'API key', href: '/projects/demo/api-keys' };
    expect(apiKeySetupCheck('sk_provon_Wr4o…gBfG', action)).toEqual({
      id: 'api-key',
      label: 'API key',
      status: 'ready',
      action,
    });
  });

  it('lets the worst check drive the status tone', () => {
    const ready: SetupCheck = { id: 'a', label: 'A', status: 'ready' };
    const checking: SetupCheck = { id: 'b', label: 'B', status: 'checking' };
    const missing: SetupCheck = { id: 'c', label: 'C', status: 'missing' };
    expect(setupCheckTone([])).toBe('checking');
    expect(setupCheckTone([ready])).toBe('ready');
    expect(setupCheckTone([ready, checking])).toBe('checking');
    expect(setupCheckTone([ready, checking, missing])).toBe('missing');
  });

  it('summarizes injected checks for assistive labels', () => {
    expect(setupStatusSummary([])).toBe('No setup checks');
    expect(
      setupStatusSummary([
        { id: 'api-key', label: 'API key', status: 'ready' },
        { id: 'hooks', label: 'Hooks', status: 'missing' },
      ]),
    ).toBe('API key ready, Hooks missing');
  });
});
