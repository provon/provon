import { describe, expect, it, vi } from 'vitest';
import {
  assertWebhookDestinationAllowed,
  isPrivateHost,
  parseWebhookUrl,
  resolveWebhookUrlPolicy,
} from './url.js';

describe('isPrivateHost', () => {
  it.each([
    '127.0.0.1',
    'localhost',
    '169.254.169.254',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '0.0.0.0',
    '224.0.0.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '198.18.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd00::1',
    'fe80::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    // IPv4-compatible forms (::127.0.0.1 normalizes to ::7f00:1).
    '::7f00:1',
    '::127.0.0.1',
  ])('classifies %s as private', (host) => {
    expect(isPrivateHost(host)).toBe(true);
  });

  it.each(['example.com', '8.8.8.8', '2606:4700::1', '2001:4860:4860::8888'])(
    'classifies %s as public',
    (host) => {
      expect(isPrivateHost(host)).toBe(false);
    },
  );
});

describe('parseWebhookUrl policy', () => {
  it('blocks the IPv4-compatible IPv6 loopback bypass under the strict policy', () => {
    expect(() => parseWebhookUrl('https://[::127.0.0.1]/hook', {})).toThrow(/public host/);
    expect(() => parseWebhookUrl('https://[::7f00:1]/hook', {})).toThrow(/public host/);
  });

  it('normalizes integer/hex IPv4 encodings before classifying', () => {
    expect(() => parseWebhookUrl('http://2130706433/hook', {})).toThrow(/public host/);
    expect(() => parseWebhookUrl('http://0x7f000001/hook', {})).toThrow(/public host/);
  });

  it('requires https for public hosts under the strict policy', () => {
    expect(() => parseWebhookUrl('http://example.com/hook', {})).toThrow(/https/);
    expect(() => parseWebhookUrl('https://example.com/hook', {})).not.toThrow();
  });

  it('allows private and plain-http destinations when allowPrivate is set', () => {
    expect(() =>
      parseWebhookUrl('http://127.0.0.1:9000/hook', { allowPrivate: true }),
    ).not.toThrow();
    expect(() => parseWebhookUrl('http://10.0.0.1/hook', { allowPrivate: true })).not.toThrow();
  });

  it('rejects credentials and non-http(s) protocols', () => {
    expect(() => parseWebhookUrl('https://user:pass@example.com', {})).toThrow(/credentials/);
    expect(() => parseWebhookUrl('ftp://example.com', {})).toThrow(/http or https/);
  });
});

describe('resolveWebhookUrlPolicy', () => {
  it('defaults private targets to the Node deployment only, while keeping public https', () => {
    expect(
      resolveWebhookUrlPolicy({ allowPrivateSetting: undefined, deploymentTarget: 'node-server' }),
    ).toEqual({ allowPrivate: true, allowPublicHttp: false });
    expect(
      resolveWebhookUrlPolicy({ allowPrivateSetting: undefined, deploymentTarget: 'worker' }),
    ).toEqual({ allowPrivate: false, allowPublicHttp: false });
  });

  it('keeps public http blocked on the Node default even though private targets are allowed', () => {
    const policy = resolveWebhookUrlPolicy({
      allowPrivateSetting: undefined,
      deploymentTarget: 'node-server',
    });
    expect(() => parseWebhookUrl('http://example.com/hook', policy)).toThrow(/https/);
    expect(() => parseWebhookUrl('http://127.0.0.1/hook', policy)).not.toThrow();
  });

  it('lets an explicit setting override the deployment default', () => {
    expect(
      resolveWebhookUrlPolicy({ allowPrivateSetting: 'false', deploymentTarget: 'node-server' }),
    ).toEqual({ allowPrivate: false, allowPublicHttp: false });
    // Explicit true is the guarded-environment escape hatch: private + plain http.
    expect(
      resolveWebhookUrlPolicy({ allowPrivateSetting: 'true', deploymentTarget: 'worker' }),
    ).toEqual({ allowPrivate: true, allowPublicHttp: true });
  });
});

describe('assertWebhookDestinationAllowed DNS guard', () => {
  it('accepts a public hostname whose resolver answers only public addresses', async () => {
    const resolveHostname = vi.fn(async () => ['8.8.8.8', '2606:4700::1']);
    await expect(
      assertWebhookDestinationAllowed('https://hooks.example.com/hook', {
        resolveHostname,
      }),
    ).resolves.toBeInstanceOf(URL);
    expect(resolveHostname).toHaveBeenCalledWith('hooks.example.com');
  });

  it('rejects a public name that resolves to a private or link-local address', async () => {
    await expect(
      assertWebhookDestinationAllowed('https://rebind.example/hook', {
        resolveHostname: async () => ['127.0.0.1'],
      }),
    ).rejects.toThrow(/public host/);
    await expect(
      assertWebhookDestinationAllowed('https://metadata.example/hook', {
        resolveHostname: async () => ['169.254.169.254'],
      }),
    ).rejects.toThrow(/public host/);
  });

  it('fails closed when resolution errors or returns no addresses', async () => {
    await expect(
      assertWebhookDestinationAllowed('https://missing.example/hook', {
        resolveHostname: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toThrow(/could not be resolved/);
    await expect(
      assertWebhookDestinationAllowed('https://empty.example/hook', {
        resolveHostname: async () => [],
      }),
    ).rejects.toThrow(/did not resolve/);
  });

  it('skips DNS resolution for IP literals and when private targets are allowed', async () => {
    const resolveHostname = vi.fn(async () => ['10.0.0.1']);
    await expect(
      assertWebhookDestinationAllowed('https://8.8.8.8/hook', { resolveHostname }),
    ).resolves.toBeInstanceOf(URL);
    expect(resolveHostname).not.toHaveBeenCalled();

    await expect(
      assertWebhookDestinationAllowed('https://lan.example/hook', {
        allowPrivate: true,
        resolveHostname,
      }),
    ).resolves.toBeInstanceOf(URL);
  });
});
