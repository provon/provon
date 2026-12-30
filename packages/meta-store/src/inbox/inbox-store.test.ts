import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleTaskStore } from '../tasks/task-store.js';
import { DrizzleInboxStore } from './inbox-store.js';

const projectId = 'project-1';
const userId = 'user-1';
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

let client: Client;
let dbPath: string;
let store: DrizzleInboxStore;
let taskStore: DrizzleTaskStore;

beforeEach(async () => {
  dbPath = join(tmpdir(), `provon-inbox-store-${randomUUID()}.db`);
  client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Org', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1);
     INSERT INTO users (id, email, created_at, updated_at)
     VALUES ('user-1', 'a@example.test', 1, 1);`,
  );
  store = new DrizzleInboxStore(createMetaDb(client) as never);
  taskStore = new DrizzleTaskStore(createMetaDb(client) as never);
});

afterEach(() => {
  client.close();
  rmSync(dbPath, { force: true });
});

async function createTask() {
  const runner = await taskStore.registerRunner({
    projectId,
    deviceId: 'device-1',
    deviceName: 'macbook',
    agent: 'claude',
    agentVersion: '1.0.0',
    capabilities: { models: [] },
    now: 1_000,
  });
  const { task } = await taskStore.createTask({
    projectId,
    runnerId: runner.id,
    agent: 'claude',
    createdByType: 'user',
    createdById: userId,
    prompt: 'Fix the failing test',
    model: null,
    reasoningEffort: null,
    contextRefs: [],
    sourceFolders: [{ path: '/workspace/project', primary: true }],
    stage: 'planned',
    waitNote: null,
    now: 2_000,
  });
  return task;
}

describe('DrizzleInboxStore', () => {
  it('stores notification preferences per project member', async () => {
    expect(await store.getInboxNotificationPreferences(projectId, userId)).toBeNull();
    const preferences = {
      scope: 'project' as const,
      kinds: {
        answer: true,
        unblock: true,
        reconnect: false,
        decide: true,
        review: false,
        mention: true,
        reply: false,
        comment: true,
      },
      system: true,
    };
    expect(
      await store.setInboxNotificationPreferences(projectId, userId, preferences, 2_000),
    ).toEqual(preferences);
    expect(await store.getInboxNotificationPreferences(projectId, userId)).toEqual(preferences);

    const updated = { ...preferences, scope: 'mine' as const, system: false };
    await store.setInboxNotificationPreferences(projectId, userId, updated, 3_000);
    expect(await store.getInboxNotificationPreferences(projectId, userId)).toEqual(updated);
  });

  it('tracks read, archived and snoozed handling per task', async () => {
    const task = await createTask();
    expect(await store.listInboxItemStates(projectId, userId, [task.id])).toEqual([]);

    await store.setInboxItemRead({
      projectId,
      userId,
      taskId: task.id,
      itemId: 'item-1',
      read: true,
      now: 3_000,
    });
    await store.setInboxItemSnoozed({
      projectId,
      userId,
      taskId: task.id,
      itemId: 'item-1',
      until: 9_000,
      now: 3_100,
    });
    expect(await store.listInboxItemStates(projectId, userId, [task.id])).toEqual([
      {
        taskId: task.id,
        readItemId: 'item-1',
        archivedItemId: null,
        snoozedItemId: 'item-1',
        snoozedUntil: 9_000,
      },
    ]);

    await store.setInboxItemArchived({
      projectId,
      userId,
      taskId: task.id,
      itemId: 'item-1',
      archived: true,
      now: 4_000,
    });
    expect(await store.listInboxItemStates(projectId, userId, [task.id])).toEqual([
      {
        taskId: task.id,
        readItemId: 'item-1',
        archivedItemId: 'item-1',
        snoozedItemId: null,
        snoozedUntil: null,
      },
    ]);

    await store.setInboxItemRead({
      projectId,
      userId,
      taskId: task.id,
      itemId: 'item-1',
      read: false,
      now: 4_100,
    });
    await store.setInboxItemArchived({
      projectId,
      userId,
      taskId: task.id,
      itemId: 'item-1',
      archived: false,
      now: 4_200,
    });
    expect(await store.listInboxItemStates(projectId, userId, [task.id])).toEqual([
      {
        taskId: task.id,
        readItemId: null,
        archivedItemId: null,
        snoozedItemId: null,
        snoozedUntil: null,
      },
    ]);
  });

  it('keeps handling state per member and scopes lookups to the requested tasks', async () => {
    const task = await createTask();
    await client.execute(
      `INSERT INTO users (id, email, created_at, updated_at) VALUES ('user-2', 'b@example.test', 1, 1)`,
    );
    await store.setInboxItemRead({
      projectId,
      userId,
      taskId: task.id,
      itemId: 'item-1',
      read: true,
      now: 3_000,
    });
    expect(await store.listInboxItemStates(projectId, 'user-2', [task.id])).toEqual([]);
    expect(await store.listInboxItemStates(projectId, userId, ['other-task'])).toEqual([]);
    expect(await store.listInboxItemStates(projectId, userId, [])).toEqual([]);
  });

  it('keeps the latest comment activity per member and task', async () => {
    const task = await createTask();
    await client.execute(
      `INSERT INTO users (id, email, created_at, updated_at) VALUES ('user-2', 'b@example.test', 1, 1)`,
    );
    const parent = await taskStore.addComment({
      projectId,
      taskId: task.id,
      kind: 'comment',
      authorType: 'user',
      authorId: userId,
      body: 'First note',
      now: 2_100,
    });
    expect(parent?.reply_to_comment_id).toBeNull();
    const reply = await taskStore.addComment({
      projectId,
      taskId: task.id,
      kind: 'comment',
      authorType: 'user',
      authorId: 'user-2',
      body: 'Replying to the first note',
      replyToCommentId: parent!.id,
      now: 2_200,
    });
    expect(reply?.reply_to_comment_id).toBe(parent!.id);
    expect((await taskStore.listComments(projectId, task.id))[1]?.reply_to_comment_id).toBe(
      parent!.id,
    );

    await store.recordInboxActivities([
      {
        projectId,
        taskId: task.id,
        commentId: parent!.id,
        kind: 'comment',
        actorType: 'user',
        actorId: 'user-2',
        recipientUserId: userId,
        excerpt: 'First note',
        createdAt: 2_100,
      },
      {
        projectId,
        taskId: task.id,
        commentId: reply!.id,
        kind: 'reply',
        actorType: 'user',
        actorId: 'user-2',
        recipientUserId: userId,
        excerpt: 'Replying to the first note',
        createdAt: 2_200,
      },
    ]);
    expect(await store.listInboxActivities(projectId, userId)).toEqual([
      {
        taskId: task.id,
        commentId: reply!.id,
        kind: 'reply',
        actorType: 'user',
        actorId: 'user-2',
        excerpt: 'Replying to the first note',
        createdAt: 2_200,
      },
    ]);
    expect(await store.listInboxActivities(projectId, 'user-2')).toEqual([]);
    expect(await store.listInboxActivities(projectId, userId, [task.id])).toHaveLength(1);
    expect(await store.listInboxActivities(projectId, userId, ['other-task'])).toEqual([]);
    expect(await store.listInboxActivities(projectId, userId, [])).toEqual([]);

    // A newer comment replaces the previous activity on the same task.
    const latest = await taskStore.addComment({
      projectId,
      taskId: task.id,
      kind: 'comment',
      authorType: 'user',
      authorId: 'user-2',
      body: 'Latest mention @Alex Morgan',
      now: 2_300,
    });
    await store.recordInboxActivities([
      {
        projectId,
        taskId: task.id,
        commentId: latest!.id,
        kind: 'mention',
        actorType: 'user',
        actorId: 'user-2',
        recipientUserId: userId,
        excerpt: 'Latest mention @Alex Morgan',
        createdAt: 2_300,
      },
    ]);
    expect(await store.listInboxActivities(projectId, userId)).toMatchObject([
      { commentId: latest!.id, kind: 'mention', createdAt: 2_300 },
    ]);
  });
});
