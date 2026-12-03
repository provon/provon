import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { decryptGatewayCredential } from '@provon/gateway/providers/credential-secrets';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedGatewayProviderKeys } from './provider-keys.js';

const CREDENTIAL_SECRET_KEY = 'demo-provider-keys-secret';

describe('seedGatewayProviderKeys', () => {
  it('writes keys, sealed credentials, and bindings that round-trip against the store', () => {
    return (async () => {
      const directory = await mkdtemp(join(tmpdir(), 'provon-demo-provider-keys-'));
      const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
      const db = createMetaDb(client);
      const organizationId = 'org_demo_provider_keys';
      const projectId = 'pro_demo_provider_keys';
      const anchorMs = Date.UTC(2026, 9, 10, 0, 0, 0);
      try {
        await applyMetaDbMigrations(client);
        await seedWorkspace(db, organizationId, projectId);

        const result = await seedGatewayProviderKeys(
          db,
          organizationId,
          projectId,
          anchorMs,
          CREDENTIAL_SECRET_KEY,
        );
        expect(result).toEqual({ keys: 8, credentials: 9, modelBindings: 13 });

        const keys = await db.select().from(metaSchema.gatewayProviderKeys);
        expect(keys).toHaveLength(8);
        for (const key of keys) {
          // Explicit preset provider kind; no deleted rows.
          expect(key.providerKind).toBe('preset');
          expect(key.deletedAt).toBeNull();
        }

        const credentials = await db.select().from(metaSchema.gatewayProviderCredentials);
        expect(credentials).toHaveLength(9);
        for (const credential of credentials) {
          expect(credential.encryptedSecret.startsWith('v1.')).toBe(true);
          // The sealed blob never contains the plaintext API key.
          expect(credential.encryptedSecret).not.toContain('sk-proj');
          const plaintext = await decryptGatewayCredential({
            authSecret: CREDENTIAL_SECRET_KEY,
            projectId,
            credentialId: credential.id,
            encryptedSecret: credential.encryptedSecret,
          });
          const secret = JSON.parse(plaintext) as { apiKey: string };
          expect(secret.apiKey).toMatch(/^(sk-|AIza|liquid_demo_|fastino_demo_|typesafe_demo_)/);
        }

        const bindings = await db.select().from(metaSchema.gatewayProviderKeyModelBindings);
        expect(bindings).toHaveLength(13);
        for (const binding of bindings) {
          // Bound model rows are normalized and reference the seeded pricing profiles.
          expect(binding.normalizedGatewayModelId).toBe(
            binding.normalizedGatewayModelId.trim().toLowerCase(),
          );
          expect(binding.source).toMatch(/^(manual|upstream_sync|preset_manifest)$/);
        }

        // The OpenRouter bindings pin an upstream model id distinct from the
        // gateway-facing model id (cross-provider namespace mapping).
        const openrouterBindings = bindings.filter(
          (binding) => binding.upstreamModelId !== binding.gatewayModelId,
        );
        expect(openrouterBindings.length).toBeGreaterThan(0);
      } finally {
        client.close();
        await rm(directory, { recursive: true, force: true });
      }
    })();
  });
});
