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

async function applyMigrations(client: ReturnType<typeof createClient>): Promise<void> {
  const migrationsDirectory = new URL('../../drizzle/', import.meta.url);
  const migrationFiles = (await readdir(migrationsDirectory))
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
  if (migrationFiles.length === 0) throw new Error('Meta-store migrations not found');
  for (const migrationFile of migrationFiles) {
    const migration = await readFile(new URL(migrationFile, migrationsDirectory), 'utf8');
    await client.executeMultiple(migration.replaceAll('--> statement-breakpoint', ''));
  }
}

describe('runMetaStoreMaintenance', () => {
  it('deletes expired runtime receipts in bounded, repeatable batches', async () => {
    const file = join(tmpdir(), `provon-meta-maintenance-${randomUUID()}.db`);
    files.push(file);
    const client = createClient({ url: `file:${file}` });
    await applyMigrations(client);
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
    const result = await runMetaStoreMaintenance(createMetaDb(client), {
      now,
      batchSize: 100,
    });

    expect(result.userAccessGrants).toBe(1);
    expect(result.userAuthorizationCodes).toBe(1);
    expect((await client.execute('SELECT * FROM user_access_grants')).rows).toHaveLength(0);
    expect((await client.execute('SELECT * FROM user_authorization_codes')).rows).toHaveLength(0);
    await client.close();
  });

  it('drains agent task children in bounded batches before deleting tasks and the project', async () => {
    const file = join(tmpdir(), `provon-meta-task-purge-${randomUUID()}.db`);
    files.push(file);
    const client = createClient({ url: `file:${file}` });
    await client.execute('PRAGMA foreign_keys = ON');
    await applyMigrations(client);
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
    await client.execute(
      "INSERT INTO task_runners (organization_id, id, device_id, device_name, agent, last_seen_at, created_at, updated_at) VALUES ('org_1', 'runner_1', 'device_1', 'Device', 'claude-code', 1, 1, 1)",
    );
    await client.execute(
      "INSERT INTO agent_tasks (project_id, id, prompt, source_folders, stage, created_by_type, created_by_id, created_at, updated_at) VALUES ('project_1', 'task_1', 'Do work', '[]', 'review', 'user', 'user_1', 1, 1)",
    );
    await client.execute(
      "INSERT INTO agent_task_runs (project_id, id, task_id, runner_id, agent, prompt, status, created_at, updated_at) VALUES ('project_1', 'run_1', 'task_1', 'runner_1', 'claude-code', 'Do work', 'completed', 1, 1)",
    );
    for (const seq of [1, 2, 3]) {
      await client.execute({
        sql: `INSERT INTO agent_task_messages
          (project_id, id, task_id, run_id, seq, kind, payload, created_at)
          VALUES ('project_1', ?, 'task_1', 'run_1', ?, 'text', '{}', 1)`,
        args: [`message_${seq}`, seq],
      });
    }
    await client.execute(
      "INSERT INTO agent_task_comments (project_id, id, task_id, kind, author_type, author_id, body, created_at) VALUES ('project_1', 'comment_1', 'task_1', 'comment', 'user', 'user_1', 'note', 1)",
    );
    await client.execute(
      "INSERT INTO agent_task_questions (project_id, id, task_id, text, status, asked_by_type, asked_by_id, asked_at) VALUES ('project_1', 'question_1', 'task_1', 'Which env?', 'open', 'runner', 'runner_1', 1)",
    );

    const first = await runMetaStoreMaintenance(createMetaDb(client), { now, batchSize: 2 });
    expect(first.projectChildRows).toBe(4);
    expect(first.projects).toBe(0);
    expect((await client.execute('SELECT id FROM agent_task_messages')).rows).toHaveLength(1);
    expect((await client.execute('SELECT id FROM agent_task_runs')).rows).toHaveLength(1);
    expect((await client.execute('SELECT id FROM agent_tasks')).rows).toHaveLength(1);

    const second = await runMetaStoreMaintenance(createMetaDb(client), { now, batchSize: 2 });
    expect(second.projectChildRows).toBe(3);
    expect(second.projects).toBe(1);
    for (const table of [
      'agent_tasks',
      'agent_task_runs',
      'agent_task_messages',
      'agent_task_comments',
      'agent_task_questions',
    ]) {
      expect((await client.execute(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
    }
    expect((await client.execute('SELECT id FROM task_runners')).rows).toHaveLength(1);
    await client.close();
  });
});
