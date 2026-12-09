import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isWorkbenchBuildEnvironmentCurrent,
  workbenchBuildEnvironment,
} from './workbench-build-environment.js';
import type { ReleaseGraph } from './configuration.js';
import { TEST_ACCOUNT_EMAIL, TEST_ACCOUNT_PASSWORD } from '../seeds/demo/seed-data.js';

const emptyRoot = join(tmpdir(), 'provon-workbench-env-empty');

const release = (profile?: string, configTemplate?: string): ReleaseGraph => ({
  schemaVersion: 1,
  release: { product: 'provon' },
  naming: { profile },
  components: configTemplate
    ? [{ id: 'pages', kind: 'pages', baseName: 'provon-app', configTemplate }]
    : [],
});

const templateRoot = (vars: readonly string[]): string => {
  const root = mkdtempSync(join(tmpdir(), 'provon-workbench-env-'));
  writeFileSync(join(root, 'wrangler.toml'), `[vars]\n${vars.join('\n')}\n`);
  return root;
};

const releaseWithApi = (profile?: string): ReleaseGraph => ({
  schemaVersion: 1,
  release: { product: 'provon' },
  naming: { profile },
  components: [
    { id: 'api', kind: 'worker', baseName: 'provon-api', configTemplate: 'api.toml' },
    { id: 'pages', kind: 'pages', baseName: 'provon-app', configTemplate: 'wrangler.toml' },
  ],
});

/** A Workbench/API pair whose API template declares the given routing block. */
const apiRoot = (routing: string): string => {
  const root = mkdtempSync(join(tmpdir(), 'provon-workbench-env-'));
  writeFileSync(join(root, 'api.toml'), routing);
  writeFileSync(join(root, 'wrangler.toml'), '[vars]\n');
  return root;
};

const customDomain = (pattern: string): string =>
  `[[routes]]\npattern = "${pattern}"\ncustom_domain = true\n`;

describe('Workbench build environment', () => {
  it('rejects stale or missing build configuration regardless of key order', () => {
    const expected = workbenchBuildEnvironment(emptyRoot, release('demo'));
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
  it('derives the API bridge from the API custom-domain route', () => {
    const root = apiRoot(customDomain('api.example.test'));
    const env = workbenchBuildEnvironment(root, releaseWithApi('demo'));
    expect(env.PROVON_API_ORIGIN).toBe('https://api.example.test');
    expect(env.PROVON_BROWSER_API_ORIGIN).toBe('https://api.example.test');
  });
  it('keeps the API bridge empty when the API declares no custom domain', () => {
    const env = workbenchBuildEnvironment(apiRoot('[vars]\n'), releaseWithApi());
    expect(env.PROVON_API_ORIGIN).toBe('');
    expect(env.PROVON_BROWSER_API_ORIGIN).toBe('');
  });
  it('sets public presentation values only for the explicit Demo profile', () => {
    const root = apiRoot(customDomain('api.example.test'));
    const env = workbenchBuildEnvironment(root, releaseWithApi('demo'));
    expect(env.PROVON_DASHBOARD_DEFAULT_TIME_RANGE).toBe('all');
    // Credentials are conveyed via prefill; the notice stays empty unless explicitly set.
    expect(env.PROVON_SIGN_IN_NOTICE).toBe('');
    expect(JSON.parse(env.PROVON_SIGN_IN_PREFILL!)).toEqual({
      email: TEST_ACCOUNT_EMAIL,
      password: TEST_ACCOUNT_PASSWORD,
    });
    expect(env.PROVON_API_ORIGIN).toBe('https://api.example.test');
  });
  it('honors a sign-in notice declared in the Workbench template', () => {
    const notice = JSON.stringify({
      title: 'Scheduled reset',
      lines: ['Demo data resets nightly.'],
    });
    const root = templateRoot([`PROVON_SIGN_IN_NOTICE = '${notice}'`]);
    const env = workbenchBuildEnvironment(root, release('demo', 'wrangler.toml'));
    expect(env.PROVON_SIGN_IN_NOTICE).toBe(notice);
  });
  it.each([undefined, 'saas'])(
    'does not infer presentation from a host or another profile: %j',
    (profile) => {
      const env = workbenchBuildEnvironment(emptyRoot, release(profile));
      expect(env.PROVON_DASHBOARD_DEFAULT_TIME_RANGE).toBe('');
      expect(env.PROVON_SIGN_IN_NOTICE).toBe('');
      expect(env.PROVON_SIGN_IN_PREFILL).toBe('');
    },
  );
  it('reads versioned Pages build values from the Workbench template', () => {
    const root = templateRoot([
      'PROVON_API_ORIGIN = "http://127.0.0.1:8787"',
      'PROVON_SIGN_IN_NOTICE = "Scheduled reset"',
      'PROVON_HEAD_HTML = "<script>versioned</script>"',
    ]);
    const env = workbenchBuildEnvironment(root, release('demo', 'wrangler.toml'));
    // The API bridge stays deployment-scoped; the template only documents the local default.
    expect(env.PROVON_API_ORIGIN).toBe('');
    expect(env.PROVON_SIGN_IN_NOTICE).toBe('Scheduled reset');
    expect(env.PROVON_HEAD_HTML).toBe('<script>versioned</script>');
    // Empty template values keep the profile defaults.
    expect(env.PROVON_DASHBOARD_DEFAULT_TIME_RANGE).toBe('all');
  });
  it('only forwards the allowed public Pages values from the template', () => {
    const root = templateRoot([
      'PROVON_DASHBOARD_DEFAULT_TIME_RANGE = "7d"',
      'PROVON_SIGN_IN_NOTICE = "Maintenance"',
      `PROVON_SIGN_IN_PREFILL = '{"email":"x@y.z","password":"p"}'`,
      'PROVON_HEAD_HTML = "<script>window.dataLayer = [];</script>"',
      'PRIVATE_KEY = "must-not-leak"',
    ]);
    const env = workbenchBuildEnvironment(root, release('demo', 'wrangler.toml'));
    expect(env).toEqual({
      PROVON_API_ORIGIN: '',
      PROVON_BROWSER_API_ORIGIN: '',
      PROVON_DASHBOARD_DEFAULT_TIME_RANGE: '7d',
      PROVON_SIGN_IN_NOTICE: 'Maintenance',
      PROVON_SIGN_IN_PREFILL: '{"email":"x@y.z","password":"p"}',
      PROVON_HEAD_HTML: '<script>window.dataLayer = [];</script>',
    });
  });
});
