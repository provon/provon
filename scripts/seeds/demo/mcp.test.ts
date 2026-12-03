import { decryptMcpCredential } from '@provon/mcp/credential-secrets';
import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';
import { describe, expect, it } from 'vitest';
import { TEST_ACCOUNT_ID, TEST_API_KEY_ID } from './seed-data.js';
import { mcpSeedIds, seedMcpData } from './mcp.js';

const ORGANIZATION_ID = 'org_test';
const PROJECT_ID = 'pro_test';
const ANCHOR_MS = 1_700_000_000_000;
const CREDENTIAL_SECRET_KEY = 'demo-mcp-integration-secret';

describe('seedMcpData', () => {
  it('builds a current catalog and policy snapshot with a sealed credential', async () => {
    const inserted = new Map<object, unknown>();
    const db = {
      insert(table: object) {
        return {
          values(value: unknown) {
            inserted.set(table, value);
            return Promise.resolve();
          },
        };
      },
    } as unknown as MetaDb;

    const result = await seedMcpData(
      db,
      ORGANIZATION_ID,
      PROJECT_ID,
      ANCHOR_MS,
      CREDENTIAL_SECRET_KEY,
    );

    expect(result).toEqual({
      servers: 2,
      credentials: 1,
      credentialAuditEvents: 3,
      tools: 3,
      publishedTools: 2,
      policies: 3,
    });

    const versions = inserted.get(metaSchema.mcpRevisions) as
      | typeof metaSchema.mcpRevisions.$inferInsert
      | undefined;
    const tools = inserted.get(metaSchema.mcpTools) as
      | Array<typeof metaSchema.mcpTools.$inferInsert>
      | undefined;
    const policies = inserted.get(metaSchema.mcpAccessPolicies) as
      | Array<typeof metaSchema.mcpAccessPolicies.$inferInsert>
      | undefined;
    const credentials = inserted.get(metaSchema.mcpServerCredentials) as
      | Array<typeof metaSchema.mcpServerCredentials.$inferInsert>
      | undefined;
    const credentialAuditEvents = inserted.get(metaSchema.mcpCredentialAuditEvents) as
      | Array<typeof metaSchema.mcpCredentialAuditEvents.$inferInsert>
      | undefined;
    const servers = inserted.get(metaSchema.mcpServers) as
      | Array<typeof metaSchema.mcpServers.$inferInsert>
      | undefined;

    expect(versions).toMatchObject({ policyVersion: 3, catalogVersion: 5 });
    expect(tools).toHaveLength(3);
    expect(tools?.every((tool) => tool.catalogVersion === versions?.catalogVersion)).toBe(true);
    expect(policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effect: 'deny',
          principalKind: 'api_key',
          principalRef: TEST_API_KEY_ID,
          scopeToolNamesJson: ['create_incident'],
        }),
      ]),
    );
    expect(policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          effect: 'allow',
          principalKind: 'user',
          principalRef: TEST_ACCOUNT_ID,
        }),
      ]),
    );
    for (const policy of policies ?? []) {
      expect(['user', 'api_key']).toContain(policy.principalKind);
    }

    expect(servers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: mcpSeedIds(PROJECT_ID).docsServer,
          authStatus: 'not_required',
        }),
        expect.objectContaining({
          id: mcpSeedIds(PROJECT_ID).incidentServer,
          authStatus: 'active',
        }),
      ]),
    );
    expect(credentialAuditEvents).toEqual([
      expect.objectContaining({
        action: 'credential_created',
        outcome: 'succeeded',
        credentialId: mcpSeedIds(PROJECT_ID).incidentCredential,
      }),
      expect.objectContaining({
        action: 'credential_tested',
        outcome: 'succeeded',
        credentialId: mcpSeedIds(PROJECT_ID).incidentCredential,
      }),
      expect.objectContaining({
        action: 'credential_promoted',
        outcome: 'succeeded',
        credentialId: mcpSeedIds(PROJECT_ID).incidentCredential,
      }),
    ]);

    const credential = credentials?.[0];
    expect(credential).toMatchObject({
      role: 'primary',
      secretVersion: 1,
      lastVerifiedAt: ANCHOR_MS + 60_000,
    });
    expect(credential?.encryptedSecret).not.toContain('provon-demo-incident-token');
    const plaintext = await decryptMcpCredential({
      authSecret: CREDENTIAL_SECRET_KEY,
      projectId: PROJECT_ID,
      credentialId: mcpSeedIds(PROJECT_ID).incidentCredential,
      encryptedSecret: credential!.encryptedSecret,
    });
    expect(JSON.parse(plaintext)).toEqual({ token: 'provon-demo-incident-token' });
  });
});
