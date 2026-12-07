import { describe, expect, it } from 'vitest';
import {
  isWorkbenchBuildEnvironmentCurrent,
  workbenchBuildEnvironment,
} from './workbench-build-environment.js';
import type { ReleaseGraph } from './configuration.js';
import { TEST_ACCOUNT_EMAIL, TEST_ACCOUNT_PASSWORD } from '../seeds/demo/seed-data.js';

const release = (profile?: string): ReleaseGraph => ({
  schemaVersion: 1,
  release: { product: 'provon' },
  naming: { profile },
  components: [],
});

describe('Workbench build environment', () => {
  it('rejects stale or missing build configuration regardless of key order', () => {
    const expected = workbenchBuildEnvironment(release('demo'), {});
    expect(isWorkbenchBuildEnvironmentCurrent(undefined, expected)).toBe(false);
    expect(
      isWorkbenchBuildEnvironmentCurrent(
        { ...expected, PROVON_DASHBOARD_DEFAULT_TIME_RANGE: '24h' },
        expected,
      ),
    ).toBe(false);
    expect(
      isWorkbenchBuildEnvironmentCurrent({ ...expected, PROVON_SIGN_IN_PREFILL: '' }, expected),
    ).toBe(false);
    expect(
      isWorkbenchBuildEnvironmentCurrent(
        Object.fromEntries(Object.entries(expected).reverse()),
        expected,
      ),
    ).toBe(true);
  });
  it('sets public presentation values only for the explicit Demo profile', () => {
    const env = workbenchBuildEnvironment(release('demo'), {
      origins: { api: 'https://api.example.test' },
    });
    expect(env.PROVON_DASHBOARD_DEFAULT_TIME_RANGE).toBe('all');
    // Credentials are conveyed via prefill; the notice stays empty unless explicitly set.
    expect(env.PROVON_SIGN_IN_NOTICE).toBe('');
    expect(JSON.parse(env.PROVON_SIGN_IN_PREFILL!)).toEqual({
      email: TEST_ACCOUNT_EMAIL,
      password: TEST_ACCOUNT_PASSWORD,
    });
    expect(env.PROVON_API_ORIGIN).toBe('https://api.example.test');
  });
  it('still honors an explicitly configured sign-in notice', () => {
    const notice = JSON.stringify({
      title: 'Scheduled reset',
      lines: ['Demo data resets nightly.'],
    });
    const env = workbenchBuildEnvironment(release('demo'), {
      workerVars: { pages: { PROVON_SIGN_IN_NOTICE: notice } },
    });
    expect(env.PROVON_SIGN_IN_NOTICE).toBe(notice);
  });
  it.each([undefined, 'saas'])(
    'does not infer presentation from a host or another profile: %j',
    (profile) => {
      const env = workbenchBuildEnvironment(release(profile), {
        origins: { api: 'https://api.example.test' },
      });
      expect(env.PROVON_DASHBOARD_DEFAULT_TIME_RANGE).toBe('');
      expect(env.PROVON_SIGN_IN_NOTICE).toBe('');
      expect(env.PROVON_SIGN_IN_PREFILL).toBe('');
    },
  );
  it('only forwards the allowed public Pages values and honors explicit empty overrides', () => {
    const env = workbenchBuildEnvironment(release('demo'), {
      vars: { PRIVATE_KEY: 'must-not-leak' },
      workerVars: {
        pages: {
          PROVON_DASHBOARD_DEFAULT_TIME_RANGE: '7d',
          PROVON_SIGN_IN_NOTICE: '',
          PROVON_SIGN_IN_PREFILL: '',
          PROVON_HEAD_HTML: '<script>window.dataLayer = [];</script>',
          PRIVATE_KEY: 'must-not-leak',
        },
      },
    });
    expect(env).toEqual({
      PROVON_API_ORIGIN: '',
      PROVON_BROWSER_API_ORIGIN: '',
      PROVON_DASHBOARD_DEFAULT_TIME_RANGE: '7d',
      PROVON_SIGN_IN_NOTICE: '',
      PROVON_SIGN_IN_PREFILL: '',
      PROVON_HEAD_HTML: '<script>window.dataLayer = [];</script>',
    });
  });
});
