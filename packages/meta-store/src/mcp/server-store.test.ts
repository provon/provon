import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mcpCredentialAuditEvents, mcpServerCredentials } from '../schema/mcp.js';
import { createMetaDb } from '../db/meta-db.js';
import { createDrizzleMcpServerStore, type McpCredentialActor } from './server-store.js';

const ORG_ID = 'org-1';
const PROJECT_ID = 'project-1';
const CREDENTIAL_SECRET_KEY = 'test-integration-secret-key';

const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

async function setupMetaDb() {
  const dbPath = join(tmpdir(), `provon-meta-store-${randomUUID()}.db`);
  const client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Test Organization', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Test Project', 1, 1);`,
  );
  return { client, dbPath, db: createMetaDb(client) };
}

function teardownMetaDb(client: Client, dbPath: string): void {
  client.close();
  rmSync(dbPath, { force: true });
}

const actor: McpCredentialActor = { kind: 'user', ref: 'user_42' };

describe('DrizzleMcpServerStore', () => {
  let client: Client;
  let dbPath: string;
  let db: ReturnType<typeof createMetaDb>;

  beforeEach(async () => {
    const meta = await setupMetaDb();
    client = meta.client;
    dbPath = meta.dbPath;
    db = meta.db;
  });

  afterEach(() => teardownMetaDb(client, dbPath));

  it('creates, lists, updates and soft-deletes MCP servers within project scope', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => 1_000,
    });

    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Acquire upstream',
      sourceKind: 'openapi',
      baseUrl: 'https://api.acme.test/openapi.json',
      openapiSpec: { openapi: '3.1.0' },
    });
    expect(server).toMatchObject({
      sourceKind: 'openapi',
      enabled: true,
      connectionStatus: 'unknown',
      // Fresh servers start optimistically anonymous; the probe corrects the axis.
      authStatus: 'not_required',
      baseUrl: 'https://api.acme.test/openapi.json',
    });
    expect(server.openapiSpec).toEqual({ openapi: '3.1.0' });

    const listed = await store.listServers({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
    });
    expect(listed).toHaveLength(1);

    const updated = await store.updateServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      connectionStatus: 'unreachable',
      lastPingAt: 2_000,
    });
    expect(updated).toMatchObject({
      connectionStatus: 'unreachable',
      lastPingAt: 2_000,
    });

    // Disabled rows are hidden from the default listing but visible with
    // includeDisabled; the tombstone filter applies either way.
    await store.updateServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      enabled: false,
    });
    expect(
      await store.listServers({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
      }),
    ).toHaveLength(0);
    expect(
      await store.listServers({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        includeDisabled: true,
      }),
    ).toHaveLength(1);

    await store.deleteServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(
      await store.listServers({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
      }),
    ).toHaveLength(0);
    expect(
      await store.listServers({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        includeDisabled: true,
      }),
    ).toHaveLength(0);
  });

  it('records the probe-discovered auth axis independently of reachability', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    expect(server.authStatus).toBe('not_required');

    await store.recordServerAuthStatus({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      authStatus: 'missing',
    });
    let read = await store.getServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(read.authStatus).toBe('missing');

    await store.recordServerAuthStatus({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      authStatus: 'active',
    });
    read = await store.getServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(read.authStatus).toBe('active');

    // Rejects an out-of-variance axis at the DB CHECK.
    await expect(
      store.recordServerAuthStatus({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        // @ts-expect-error legacy composite state is gone
        authStatus: 'ready',
      }),
    ).rejects.toThrow();
  });

  it('seals credentials at rest, never exposes plaintext, and reports kind/method/role', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => 500,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });

    const standby = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'standby',
      secret: 'standby-token',
      authMethod: 'x_api_key',
      actor,
    });

    expect(standby).toMatchObject({
      kind: 'static_secret',
      authMethod: 'x_api_key',
      role: 'backup',
      enabled: true,
      hasSecret: true,
      secretVersion: 1,
      lastVerifiedAt: null,
    });
    expect(standby).not.toHaveProperty('encryptedSecret');
    expect(JSON.stringify(standby)).not.toContain('standby-token');

    // At rest the stored blob is a sealed v1 envelope, not the raw token.
    const rows = await db.select().from(mcpServerCredentials);
    expect(rows[0]?.encryptedSecret).toMatch(/^v1\./);
    expect(rows[0]?.encryptedSecret).not.toContain('standby-token');

    // An unknown auth method is rejected before anything is persisted.
    await expect(
      store.createCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        secret: 'nope',
        // @ts-expect-error intentionally outside the whitelist
        authMethod: 'cookie',
        actor,
      }),
    ).rejects.toThrow(/auth method/);
  });

  it('bumps secretVersion on secret rotation but not on label-only edits', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    const cred = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      secret: 'rotated-token-v1',
      authMethod: 'authorization_bearer',
      actor,
    });
    expect(cred.secretVersion).toBe(1);

    const relabeled = await store.updateCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      label: 'renamed',
    });
    expect(relabeled.secretVersion).toBe(1);

    const rotated = await store.rotateCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      secret: 'rotated-token-v2',
      actor,
    });
    expect(rotated.secretVersion).toBe(2);
    const rotationEvents = await db.select().from(mcpCredentialAuditEvents);
    expect(rotationEvents.filter((event) => event.action === 'credential_rotated')).toEqual([
      expect.objectContaining({
        credentialId: cred.id,
        actorKind: actor.kind,
        actorRef: actor.ref,
        outcome: 'succeeded',
      }),
    ]);

    // The resolved identity pairs credentialId + version; the secret itself is
    // never reflected.
    const unsealed = await store.unsealCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
    });
    expect(unsealed).toMatchObject({
      credentialId: cred.id,
      secretVersion: 2,
      authMethod: 'authorization_bearer',
    });
    expect(unsealed.secret).toBe('rotated-token-v2');
  });

  it('atomically switches primary after a verified cutover and flips the auth axis', async () => {
    let clock = 500;
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => clock,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });

    const first = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'first',
      secret: 'first-token',
      authMethod: 'authorization_bearer',
      actor,
    });
    const second = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'second',
      secret: 'second-token',
      authMethod: 'x_api_key',
      actor,
    });

    // Nothing is primary until an explicit, verified promotion.
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toBeNull();

    clock = 900;
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: first.id,
      actor,
    });
    const promoted = await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: first.id,
      actor,
    });
    expect(promoted).toMatchObject({ role: 'primary', lastVerifiedAt: 900 });
    // Promoting a primary flips the persisted auth axis to active.
    expect(
      (
        await store.getServer({
          organizationId: ORG_ID,
          projectId: PROJECT_ID,
          serverId: server.id,
        })
      ).authStatus,
    ).toBe('active');

    let active = await store.unsealActiveCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(active).toEqual({
      secret: 'first-token',
      authMethod: 'authorization_bearer',
      credentialId: first.id,
      secretVersion: 1,
    });

    // Verified cutover: demote the old primary and promote the candidate in one
    // atomic batch.
    clock = 1200;
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: second.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: second.id,
      actor,
    });

    const roles = await store.listCredentials({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(roles.map((cred) => [cred.id, cred.role])).toEqual([
      [second.id, 'primary'],
      [first.id, 'backup'],
    ]);

    active = await store.unsealActiveCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(active).toEqual({
      secret: 'second-token',
      authMethod: 'x_api_key',
      credentialId: second.id,
      secretVersion: 1,
    });

    // Promoting an unknown credential throws and must not move the primary.
    await expect(
      store.promoteCredentialAsPrimary({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        credentialId: 'missing',
        actor,
      }),
    ).rejects.toThrow(/not found/);
    active = await store.unsealActiveCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(active).toMatchObject({ secret: 'second-token' });
  });

  it('records a primary test failure as invalid without stamping lastVerifiedAt', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    const current = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      secret: 'current-token',
      authMethod: 'authorization_bearer',
      actor,
    });
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: current.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: current.id,
      actor,
    });
    expect(
      (
        await store.getServer({
          organizationId: ORG_ID,
          projectId: PROJECT_ID,
          serverId: server.id,
        })
      ).authStatus,
    ).toBe('active');

    // The primary then fails upstream: axis flips to invalid, timestamp untouched.
    await store.recordCredentialTestFailure({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: current.id,
      actor,
    });
    expect(
      (
        await store.getServer({
          organizationId: ORG_ID,
          projectId: PROJECT_ID,
          serverId: server.id,
        })
      ).authStatus,
    ).toBe('invalid');
    const view = await store.getCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: current.id,
    });
    expect(view.lastVerifiedAt).not.toBeNull();
  });

  it('rejects promoting an unverified candidate and leaves the current primary unchanged', async () => {
    let clock = 500;
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => clock,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    const current = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      secret: 'current-token',
      authMethod: 'authorization_bearer',
      actor,
    });
    const candidate = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      secret: 'candidate-token',
      authMethod: 'x_api_key',
      actor,
    });
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: current.id,
      actor,
    });
    clock = 600;
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: current.id,
      actor,
    });

    clock = 700;
    await expect(
      store.promoteCredentialAsPrimary({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        credentialId: candidate.id,
        actor,
      }),
    ).rejects.toThrow(/isolation-verified/);

    let active = await store.unsealActiveCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(active).toMatchObject({ secret: 'current-token' });
    const candidateView = await store.getCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: candidate.id,
    });
    expect(candidateView.lastVerifiedAt).toBeNull();

    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: candidate.id,
      actor,
    });
    clock = 800;
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: candidate.id,
      actor,
    });
    active = await store.unsealActiveCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(active).toMatchObject({ secret: 'candidate-token' });
  });

  it('pauses, resumes, revokes, and reads a single credential; revoke-last flips revoked', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    const cred = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      secret: 'token',
      authMethod: 'authorization_bearer',
      actor,
    });
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor,
    });

    const read = await store.getCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
    });
    expect(read.id).toBe(cred.id);

    // Pausing the primary removes it from the outbound path but does NOT change
    // the persisted auth axis (it is an operational hold, not an auth outcome).
    await store.pauseCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor,
    });
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toBeNull();
    expect(
      (
        await store.getServer({
          organizationId: ORG_ID,
          projectId: PROJECT_ID,
          serverId: server.id,
        })
      ).authStatus,
    ).toBe('active');

    await store.resumeCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor,
    });
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toMatchObject({ secret: 'token' });

    // Revoke the LAST credential: the axis flips to revoked.
    await store.revokeCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: cred.id,
      actor,
    });
    expect(
      (
        await store.getServer({
          organizationId: ORG_ID,
          projectId: PROJECT_ID,
          serverId: server.id,
        })
      ).authStatus,
    ).toBe('revoked');
    await expect(
      store.listCredentials({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toHaveLength(0);
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toBeNull();
  });

  it('returns null when no active credential exists', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'No creds',
      sourceKind: 'mcp',
    });
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toBeNull();
  });

  it('pause primary A, promote backup B leaves B active, and resuming A never creates a second primary', async () => {
    let clock = 500;
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
      now: () => clock,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });

    const first = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'A',
      secret: 'token-a',
      authMethod: 'authorization_bearer',
      actor,
    });
    const backup = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      label: 'B',
      secret: 'token-b',
      authMethod: 'x_api_key',
      actor,
    });

    expect(first.role).toBe('backup');
    clock = 800;
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: first.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: first.id,
      actor,
    });

    await store.pauseCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: first.id,
      actor,
    });
    clock = 1_200;
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: backup.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: backup.id,
      actor,
    });

    const rolesAfterCutover = await store.listCredentials({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      includeDisabled: true,
    });
    expect(rolesAfterCutover.map((cred) => [cred.id, cred.role, cred.enabled])).toEqual([
      [backup.id, 'primary', true],
      [first.id, 'backup', false],
    ]);
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toMatchObject({ secret: 'token-b' });

    const resumed = await store.resumeCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: first.id,
      actor,
    });
    expect(resumed).toMatchObject({ role: 'backup', enabled: true });
    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toMatchObject({ secret: 'token-b' });

    const active = await store.listCredentials({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
    });
    expect(active.filter((cred) => cred.role === 'primary')).toHaveLength(1);
    expect(active.find((cred) => cred.id === backup.id)?.role).toBe('primary');
  });

  it('unseals an explicitly addressed credential for isolation tests without touching primary routing', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });
    const candidate = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      secret: 'candidate-token',
      authMethod: 'x_api_key',
      actor,
    });

    const unsealed = await store.unsealCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: candidate.id,
    });
    expect(unsealed).toMatchObject({
      secret: 'candidate-token',
      authMethod: 'x_api_key',
      credentialId: candidate.id,
      secretVersion: 1,
    });

    await expect(
      store.unsealActiveCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
      }),
    ).resolves.toBeNull();

    await expect(
      store.unsealCredential({
        organizationId: ORG_ID,
        projectId: 'wrong_project',
        serverId: server.id,
        credentialId: candidate.id,
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      store.unsealCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        credentialId: 'missing',
      }),
    ).rejects.toThrow(/not found/);

    await store.revokeCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      credentialId: candidate.id,
      actor,
    });
    await expect(
      store.unsealCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        credentialId: candidate.id,
      }),
    ).rejects.toThrow(/not found/);
  });

  it('rolls back the credential write when its audit row fails to commit', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });
    const server = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Upstream',
      sourceKind: 'mcp',
    });

    // Inject a trigger that ABORTs every audit insert. Because the credential
    // write and the audit insert share one db.batch(), the whole batch must
    // roll back — the credential row must not survive a failed audit.
    await client.execute(
      `CREATE TRIGGER fail_mcp_audit BEFORE INSERT ON mcp_credential_audit_events
       BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END`,
    );

    await expect(
      store.createCredential({
        organizationId: ORG_ID,
        projectId: PROJECT_ID,
        serverId: server.id,
        secret: 'should-not-persist',
        authMethod: 'authorization_bearer',
        actor,
      }),
    ).rejects.toThrow(/injected audit failure/);

    // The credential insert rolled back with the failed audit insert.
    const remaining = await store.listCredentials({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: server.id,
      includeDisabled: true,
    });
    expect(remaining).toHaveLength(0);
    expect(JSON.stringify(await db.select().from(mcpServerCredentials))).not.toContain(
      'should-not-persist',
    );
  });

  it('projects callable servers in one batch: not_required, active-with-primary, and everything else', async () => {
    const store = createDrizzleMcpServerStore({
      db,
      credentialSecretKey: CREDENTIAL_SECRET_KEY,
    });

    const anonymous = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Anonymous',
      sourceKind: 'mcp',
    });
    const active = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Active',
      sourceKind: 'mcp',
    });
    const missing = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Missing',
      sourceKind: 'mcp',
    });
    await store.recordServerAuthStatus({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: missing.id,
      authStatus: 'missing',
    });

    const credential = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: active.id,
      secret: 'active-token',
      authMethod: 'authorization_bearer',
      actor,
    });
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: active.id,
      credentialId: credential.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: active.id,
      credentialId: credential.id,
      actor,
    });

    // Active axis without an enabled primary (pause it) is not callable.
    const paused = await store.createServer({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      displayName: 'Paused credential',
      sourceKind: 'mcp',
    });
    const pausedCredential = await store.createCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: paused.id,
      secret: 'paused-token',
      authMethod: 'authorization_bearer',
      actor,
    });
    await store.recordCredentialTestSuccess({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: paused.id,
      credentialId: pausedCredential.id,
      actor,
    });
    await store.promoteCredentialAsPrimary({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: paused.id,
      credentialId: pausedCredential.id,
      actor,
    });
    await store.updateCredential({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverId: paused.id,
      credentialId: pausedCredential.id,
      enabled: false,
    });

    const callable = await store.listCallableServerIds({
      organizationId: ORG_ID,
      projectId: PROJECT_ID,
      serverIds: [anonymous.id, active.id, missing.id, paused.id, 'server_does_not_exist'],
    });

    expect([...callable].sort()).toEqual([active.id, anonymous.id].sort());
  });
});
