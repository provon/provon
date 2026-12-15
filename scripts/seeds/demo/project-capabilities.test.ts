import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { decryptConnectorSecret } from '@provon/api/connectors/secrets';
import { normalizeGatewayConfig } from '@provon/gateway/settings/schema';
import { normalizeGuardrailConfig } from '@provon/guardrails/config';
import { createMetaDb, metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedProjectCapabilities } from './project-capabilities.js';

const CREDENTIAL_SECRET_KEY = 'demo-project-capabilities-secret';

async function withMetaDb(
  fn: (db: MetaDb, projectId: string, organizationId: string) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'provon-demo-capabilities-'));
  const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
  const db = createMetaDb(client);
  const organizationId = 'org_demo_capabilities';
  const projectId = 'pro_demo_capabilities';
  try {
    await applyMetaDbMigrations(client);
    await seedWorkspace(db, organizationId, projectId);
    await fn(db, projectId, organizationId);
  } finally {
    client.close();
    await rm(directory, { recursive: true, force: true });
  }
}

describe('seedProjectCapabilities', () => {
  it('seals integration credentials with the current ciphertext protocol and they round-trip', () => {
    return withMetaDb(async (db, projectId) => {
      const anchorMs = Date.UTC(2026, 9, 10, 0, 0, 0);
      const count = await seedProjectCapabilities(db, projectId, anchorMs, CREDENTIAL_SECRET_KEY);
      expect(count).toBe(6);

      const integrations = await db
        .select()
        .from(metaSchema.projectConnectors)
        .orderBy(metaSchema.projectConnectors.createdAt);
      expect(integrations).toHaveLength(5);

      for (const row of integrations) {
        // Stale seeds wrote `demo:encrypted:<kind>` placeholders that are not
        // real seals. Every integration credential must be a v1. sealed blob.
        expect(row.encryptedSecret).not.toBeNull();
        expect(row.encryptedSecret!.startsWith('v1.')).toBe(true);
        const plaintext = await decryptConnectorSecret({
          authSecret: CREDENTIAL_SECRET_KEY,
          projectId,
          kind: row.kind,
          encryptedSecret: row.encryptedSecret!,
        });
        expect(JSON.parse(plaintext)).toEqual({
          token: `demo-${row.kind}-demo-token`,
        });
      }

      // The gateway settings row carries no vendor credential.
      const gateway = await db.query.projectGatewaySettings.findFirst({
        where: (settings, { eq }) => eq(settings.projectId, projectId),
      });
      expect(gateway?.encryptedSecret).toBeNull();
    });
  });

  it('writes a gateway integration config that survives normalizeGatewayConfig', () => {
    return withMetaDb(async (db, projectId) => {
      const anchorMs = Date.UTC(2026, 9, 10, 0, 0, 0);
      await seedProjectCapabilities(db, projectId, anchorMs, CREDENTIAL_SECRET_KEY);

      const row = await db.query.projectGatewaySettings.findFirst({
        where: (settings, { eq }) => eq(settings.projectId, projectId),
      });
      expect(row).toBeDefined();

      const config = normalizeGatewayConfig(row!.configJson);
      // The stale `observability: { otelEnabled: true }` shape is gone; the
      // current model is `observability.traceCapture`. Model-review inclusion
      // is owned by the guardrails evidence slice, not the gateway slice.
      expect(config.observability).toEqual({
        traceCapture: { mode: 'all' },
      });
      // The guardrails slice is composed separately from the gateway slice.
      expect(
        normalizeGuardrailConfig((row!.configJson as { guardrails?: unknown }).guardrails),
      ).toEqual({ mode: 'enforce' });
      expect(config.providers.map((provider) => provider.provider)).toEqual([
        'openai',
        'anthropic',
        'openrouter',
      ]);
      // The stale `routing: { kind: 'fallback', children }` tree is replaced
      // with the scorer/policy shape the gateway actually reads.
      expect(config.routingPolicy?.scorer?.strategy).toBe('balanced');
      expect(config.modelPolicies?.map((rule) => rule.modelPattern)).toEqual([
        'gpt-6.2-sol',
        'claude-*',
      ]);
      expect(config.plugins?.length).toBeGreaterThan(0);
    });
  });
});
