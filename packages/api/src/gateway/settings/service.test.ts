import { ForbiddenError } from '@provon/auth/resolver';
import { decryptGatewaySettingsSecret } from '@provon/gateway/settings/secrets';
import {
  normalizeGatewayConfig,
  type GatewaySettingsRecord,
} from '@provon/gateway/settings/schema';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';
import type { SessionUser } from '@provon/tenancy/session-user';
import { describe, expect, it, vi } from 'vitest';
import { GatewaySettingsService } from './service.js';

const authSecret = 'gateway-settings-management-test-secret';

describe('GatewaySettingsService', () => {
  it('normalizes, encrypts, and persists organization settings for an authorized user', async () => {
    const store = gatewaySettingsStore();
    const service = new GatewaySettingsService({
      store,
      credentialSecretKey: authSecret,
    });

    const result = await service.updateForUser(organizationUser('OWNER'), 'org_1', {
      enabled: true,
      config: {
        providers: [{ provider: 'openai', enabled: true }],
      },
      secret: JSON.stringify({ providers: { openai: { apiKey: 'sk-secret' } } }),
    });

    expect(store.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org_1',
        enabled: true,
        config: expect.objectContaining({
          providers: [expect.objectContaining({ provider: 'openai', enabled: true })],
        }),
        encryptedSecret: expect.not.stringContaining('sk-secret'),
      }),
    );
    const encryptedSecret = vi.mocked(store.upsert).mock.calls[0]?.[0].encryptedSecret;
    expect(typeof encryptedSecret).toBe('string');
    await expect(
      decryptGatewaySettingsSecret({
        authSecret,
        organizationId: 'org_1',
        encryptedSecret: encryptedSecret as string,
      }),
    ).resolves.toContain('sk-secret');
    expect(result.configuredProviders).toEqual(['openai']);
  });

  it('enforces organization permissions for reads and writes', async () => {
    const service = new GatewaySettingsService({
      store: gatewaySettingsStore(),
      credentialSecretKey: authSecret,
    });
    const viewer = organizationUser('VIEWER');

    await expect(service.getForUser(viewer, 'org_1')).resolves.toBeTruthy();
    await expect(
      service.updateForUser(viewer, 'org_1', {
        enabled: true,
        config: normalizeGatewayConfig({}),
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(() => service.deleteForUser(viewer, 'org_1')).toThrow(ForbiddenError);
  });

  it('propagates provider key store failures instead of falling back to secret settings', async () => {
    const error = new Error('no such table: gateway_provider_keys');
    const service = new GatewaySettingsService({
      store: gatewaySettingsStore(),
      credentialSecretKey: authSecret,
      providerKeyManager: {
        list: vi.fn(async () => {
          throw error;
        }),
      } as never,
    });

    await expect(service.getForUser(organizationUser('OWNER'), 'org_1')).rejects.toBe(error);
  });
});

function gatewaySettingsStore(): GatewaySettingsStore & {
  upsert: ReturnType<typeof vi.fn<GatewaySettingsStore['upsert']>>;
} {
  let encryptedSecret: string | null = null;
  const record = (): GatewaySettingsRecord => ({
    organizationId: 'org_1',
    enabled: true,
    config: normalizeGatewayConfig({}),
    hasSecret: encryptedSecret !== null,
    configuredProviders: [],
    lastError: null,
    createdAt: 1,
    updatedAt: 1,
  });
  const upsert = vi.fn<GatewaySettingsStore['upsert']>(async (input) => {
    if (input.encryptedSecret !== undefined) encryptedSecret = input.encryptedSecret;
    return {
      ...record(),
      enabled: input.enabled,
      config: input.config,
    };
  });
  return {
    get: vi.fn(async () => record()),
    getEncryptedSecret: vi.fn(async () => encryptedSecret),
    upsert,
    delete: vi.fn(async () => undefined),
  };
}

function organizationUser(role: 'OWNER' | 'VIEWER'): SessionUser {
  return {
    id: 'user_1',
    email: 'user@example.com',
    canCreateOrganizations: true,
    organizations: [
      {
        id: 'org_1',
        slug: 'acme',
        name: 'Acme',
        kind: 'standard',
        role,
        projects: [{ id: 'project_1', slug: 'project', name: 'Project', role, activatedAt: null }],
      },
    ],
  };
}
