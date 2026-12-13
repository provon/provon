import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createClient } from '@libsql/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import { runMetaStoreMaintenance } from './meta-store-maintenance.js';

const files: string[] = [];

afterEach(async () => {
  await Promise.all(files.splice(0).map((file) => rm(file, { force: true })));
});

describe('runMetaStoreMaintenance', () => {
  it('deletes expired runtime receipts in bounded, repeatable batches', async () => {
    const file = join(tmpdir(), `provon-meta-maintenance-${randomUUID()}.db`);
    files.push(file);
    const client = createClient({ url: `file:${file}` });
    const migrationsDirectory = new URL('../../drizzle/', import.meta.url);
    const migrationFiles = (await readdir(migrationsDirectory))
      .filter((name) => /^\d{4}_.+\.sql$/.test(name))
      .sort();
    if (migrationFiles.length === 0) throw new Error('Meta-store migrations not found');
    for (const migrationFile of migrationFiles) {
      const migration = await readFile(new URL(migrationFile, migrationsDirectory), 'utf8');
      await client.executeMultiple(migration.replaceAll('--> statement-breakpoint', ''));
    }
    const now = 2_000_000_000_000;
    await client.execute({
      sql: 'INSERT INTO users (id, email, session_valid_after, created_at, updated_at) VALUES (?, ?, 0, 1, 1)',
      args: ['user_1', 'user@example.com'],
    });
    await client.execute({
      sql: `INSERT INTO organizations
        (id, slug, name, kind, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      args: ['org_1', 'org-1', 'Organization', 'standard', 1, 1],
    });
    await client.execute({
      sql: `INSERT INTO projects
        (id, org_id, slug, name, raw_payload_retention_days, archive_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: ['project_1', 'org_1', 'project-1', 'Project', 30, 1, 1, 1],
    });
    await client.execute({
      sql: `INSERT INTO user_access_grants (
        id, user_id, client_id, access_token_hash, access_token_issued_at,
        access_token_expires_at, refresh_token_hash, refresh_token_expires_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        'user_grant_1',
        'user_1',
        'provon-cli',
        'access_hash',
        now - 2,
        now - 1,
        'refresh_hash',
        now - 1,
        1,
        1,
      ],
    });
    await client.execute({
      sql: `INSERT INTO user_authorization_codes (
        id, code_hash, user_id, client_id, redirect_uri, code_challenge,
        default_project_id, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        'user_code_1',
        'code_hash',
        'user_1',
        'provon-cli',
        'http://127.0.0.1:1234/callback',
        'challenge',
        'project_1',
        now - 1,
        1,
      ],
    });
    await client.execute({
      sql: `INSERT INTO diagnostic_backfills (
        project_id, id, rule_id, start_ms, end_ms, max_conversations,
        status, scanned_conversations, runs_created, page, created_at, finished_at
      ) VALUES (?, ?, ?, 0, 1, 1, 'completed', 1, 1, 1, ?, ?)`,
      args: ['project_1', 'backfill_old', 'rule_1', 1, now - 100 * 24 * 60 * 60_000],
    });
    for (const [id, revision] of [
      ['finding_root', 'revision_current'],
      ['finding_symptom', 'revision_current'],
    ] as const) {
      await client.execute({
        sql: `INSERT INTO findings (
          project_id, id, cluster_fingerprint, fingerprint_version, title, evidence_json,
          confidence, metadata_json, severity, score, regression_priority, severity_rank,
          impact_count, update_revision, category_key, admission_source, review_status,
          resolution_status, first_seen_at, last_seen_at, evidence_window_json,
          analysis_revision, evidence_through_ms, created_at, updated_at
        ) VALUES (?, ?, ?, 'v1', 'Finding', '[]', 1, '{}', 'high', 1, 0, 4, 0, 0,
          'runtime-interruption', 'deterministic', 'unreviewed', 'unresolved', 1, 1,
          '{"startMs":0,"endMs":1}', ?, 1, 1, 1)`,
        args: ['project_1', id, `cluster_${id}`, revision],
      });
    }
    await client.execute({
      sql: `INSERT INTO finding_observation_relations (
        project_id, id, conversation_id, analysis_revision, root_finding_id,
        symptom_finding_id, root_observation_fingerprint, symptom_observation_fingerprint,
        confidence, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
      args: [
        'project_1',
        'relation_old',
        'conversation_1',
        'revision_old',
        'finding_root',
        'finding_symptom',
        'root_observation',
        'symptom_observation',
      ],
    });

    const result = await runMetaStoreMaintenance(createMetaDb(client), {
      now,
      batchSize: 100,
    });

    expect(result.userAccessGrants).toBe(1);
    expect(result.userAuthorizationCodes).toBe(1);
    expect(result.diagnosticBackfills).toBe(1);
    expect(result.findingObservationRelations).toBe(1);
    expect((await client.execute('SELECT * FROM user_access_grants')).rows).toHaveLength(0);
    expect((await client.execute('SELECT * FROM user_authorization_codes')).rows).toHaveLength(0);
    expect((await client.execute('SELECT * FROM diagnostic_backfills')).rows).toHaveLength(0);
    expect((await client.execute('SELECT * FROM finding_observation_relations')).rows).toHaveLength(
      0,
    );
    await client.close();
  });

  it('prunes terminal webhook deliveries while keeping pending retries', async () => {
    const file = join(tmpdir(), `provon-meta-webhook-retention-${randomUUID()}.db`);
    files.push(file);
    const client = createClient({ url: `file:${file}` });
    const migrationsDirectory = new URL('../../drizzle/', import.meta.url);
    const migrationFiles = (await readdir(migrationsDirectory))
      .filter((name) => /^\d{4}_.+\.sql$/.test(name))
      .sort();
    for (const migrationFile of migrationFiles) {
      const migration = await readFile(new URL(migrationFile, migrationsDirectory), 'utf8');
      await client.executeMultiple(migration.replaceAll('--> statement-breakpoint', ''));
    }
    const now = 2_000_000_000_000;
    const old = now - 31 * 24 * 60 * 60_000;
    await client.execute(
      "INSERT INTO organizations (id, slug, name, kind, created_at, updated_at) VALUES ('org_1', 'org-1', 'Org', 'standard', 1, 1)",
    );
    await client.execute({
      sql: `INSERT INTO projects
        (id, org_id, slug, name, raw_payload_retention_days, archive_enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, 30, 1, 1, 1)`,
      args: ['project_1', 'org_1', 'project-1', 'Project'],
    });
    await client.execute({
      sql: `INSERT INTO webhook_endpoints
        (project_id, id, name, url, signing_secret_encrypted, events_json, enabled, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, 1, 1)`,
      args: [
        'project_1',
        'whep_1',
        'Ops',
        'https://example.com/hook',
        'sealed',
        '["finding.created"]',
      ],
    });
    for (const [id, status, updatedAt] of [
      ['whdl_old_succeeded', 'succeeded', old],
      ['whdl_old_failed', 'failed', old],
      ['whdl_old_pending', 'pending', old],
      ['whdl_recent_succeeded', 'succeeded', now - 1],
    ] as const) {
      await client.execute({
        sql: `INSERT INTO webhook_deliveries
          (project_id, id, endpoint_id, event_id, event_type, payload_json, status,
           attempts, max_attempts, next_attempt_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'finding.created', '{}', ?, 1, 6, 1, ?, ?)`,
        args: ['project_1', id, 'whep_1', `whev_${id}`, status, updatedAt, updatedAt],
      });
    }

    const result = await runMetaStoreMaintenance(createMetaDb(client), {
      now,
      batchSize: 100,
    });

    expect(result.webhookDeliveries).toBe(2);
    const remaining = (await client.execute('SELECT id FROM webhook_deliveries ORDER BY id')).rows;
    expect(remaining.map((row) => String(row['id']))).toEqual([
      'whdl_old_pending',
      'whdl_recent_succeeded',
    ]);
    await client.close();
  });

  it('drains large project children before deleting the soft-deleted project', async () => {
    const file = join(tmpdir(), `provon-meta-project-purge-${randomUUID()}.db`);
    files.push(file);
    const client = createClient({ url: `file:${file}` });
    const migrationsDirectory = new URL('../../drizzle/', import.meta.url);
    const migrationFiles = (await readdir(migrationsDirectory))
      .filter((name) => /^\d{4}_.+\.sql$/.test(name))
      .sort();
    for (const migrationFile of migrationFiles) {
      const migration = await readFile(new URL(migrationFile, migrationsDirectory), 'utf8');
      await client.executeMultiple(migration.replaceAll('--> statement-breakpoint', ''));
    }
    const now = 2_000_000_000_000;
    const oldDeletedAt = now - 401 * 24 * 60 * 60_000;
    await client.execute(
      "INSERT INTO organizations (id, slug, name, kind, created_at, updated_at) VALUES ('org_1', 'org-1', 'Org', 'standard', 1, 1)",
    );
    await client.execute({
      sql: `INSERT INTO projects
        (id, org_id, slug, name, raw_payload_retention_days, archive_enabled, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ?, 30, 1, 1, 1, ?)`,
      args: ['project_1', 'org_1', 'project-1', 'Project', oldDeletedAt],
    });
    for (let index = 0; index < 3; index += 1) {
      await client.execute({
        sql: `INSERT INTO findings (
          project_id, id, cluster_fingerprint, fingerprint_version, title, evidence_json,
          confidence, metadata_json, severity, score, regression_priority, severity_rank,
          impact_count, update_revision, category_key, admission_source, review_status,
          resolution_status, first_seen_at, last_seen_at,
          evidence_window_json, analysis_revision, evidence_through_ms, created_at, updated_at
        ) VALUES (?, ?, ?, 'v1', 'Finding', '[]', 1, '{}', 'high', 1, 0, 4, 0, 0,
          'runtime-interruption', 'deterministic', 'unreviewed', 'unresolved', 1, 1,
          '{"startMs":0,"endMs":1}', 'r1', 1, 1, 1)`,
        args: ['project_1', `finding_${index}`, `cluster_${index}`],
      });
    }

    const first = await runMetaStoreMaintenance(createMetaDb(client), { now, batchSize: 2 });
    expect(first.projectChildRows).toBe(2);
    expect(first.projects).toBe(0);
    expect((await client.execute('SELECT * FROM projects')).rows).toHaveLength(1);

    const second = await runMetaStoreMaintenance(createMetaDb(client), { now, batchSize: 2 });
    expect(second.projectChildRows).toBe(1);
    expect(second.projects).toBe(1);
    expect((await client.execute('SELECT * FROM projects')).rows).toHaveLength(0);
    await client.close();
  });
});
