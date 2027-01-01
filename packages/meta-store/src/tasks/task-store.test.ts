import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGENT_TASK_LEASE_MS,
  TASK_RUNNER_CHECK_STALE_MS,
  type CreateAgentTaskInput,
  type TaskRunnerCapabilities,
} from '@provon/tasks/tasks';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleTaskStore } from './task-store.js';

const organizationId = 'org-1';
const projectId = 'project-1';
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

const capabilities: TaskRunnerCapabilities = {
  models: [{ id: 'sonnet', label: 'Sonnet', reasoning_efforts: ['low', 'high'] }],
  model_discovery: { source: 'probe', reason: null },
};

let client: Client;
let dbPath: string;
let store: DrizzleTaskStore;

beforeEach(async () => {
  dbPath = join(tmpdir(), `provon-task-store-${randomUUID()}.db`);
  client = createClient({ url: `file:${dbPath}` });
  await migrate(createMetaDb(client), { migrationsFolder: MIGRATIONS_FOLDER });
  await client.executeMultiple(
    `INSERT INTO organizations (id, slug, name, created_at, updated_at)
     VALUES ('org-1', 'org-1', 'Org', 1, 1), ('org-2', 'org-2', 'Other org', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1),
            ('project-2', 'org-1', 'project-2', 'Second project', 1, 1);`,
  );
  store = new DrizzleTaskStore(createMetaDb(client) as never);
});

afterEach(() => {
  client.close();
  rmSync(dbPath, { force: true });
});

async function registerRunner(now = 1_000) {
  return store.registerRunner({
    organizationId,
    deviceId: 'device-1',
    deviceName: 'macbook',
    agent: 'claude',
    agentVersion: '1.0.0',
    capabilities,
    credentialKeyId: 'key-1',
    agentCredentialKeyId: 'agent-key-1',
    now,
  });
}

async function createTask(
  runnerId: string,
  now = 2_000,
  overrides: Partial<Pick<CreateAgentTaskInput, 'projectId' | 'sourceFolders'>> = {},
) {
  return store.createTask({
    projectId,
    runnerId,
    agent: 'claude',
    createdByType: 'user',
    createdById: 'user-1',
    prompt: 'Fix the failing test',
    model: 'sonnet',
    reasoningEffort: 'high',
    contextRefs: [{ kind: 'session', id: 'sess-1', label: 'Login trace' }],
    sourceFolders: [
      { path: '/workspace/project', primary: true },
      { path: '/workspace/dun-1', primary: false },
    ],
    now,
    ...overrides,
  });
}

describe('DrizzleTaskStore', () => {
  it('pauses queued work for a disabled provider across projects until re-enabled', async () => {
    const runner = await registerRunner();
    const first = await createTask(runner.id);
    const second = await createTask(runner.id, 2_100, { projectId: 'project-2' });
    const claim = (now: number) =>
      store.claimNextRun({
        organizationId,
        runnerId: runner.id,
        now,
        leaseMs: AGENT_TASK_LEASE_MS,
      });

    await store.setAgentProviderEnabled(organizationId, runner.agent, false);
    await store.setAgentProviderEnabled(organizationId, runner.agent, false);
    expect(await store.listDisabledAgentProviders(organizationId)).toEqual([runner.agent]);
    expect(await store.listDisabledAgentProviders('org-2')).toEqual([]);
    expect(await claim(3_000)).toBeNull();

    await store.setAgentProviderEnabled(organizationId, runner.agent, true);
    expect(await claim(3_100)).toMatchObject({ id: first.run.id });
    await store.setAgentProviderEnabled(organizationId, runner.agent, false);
    const completed = await store.completeRun(
      projectId,
      runner.id,
      first.run.id,
      1,
      { text: 'Done' },
      3_200,
    );
    expect(completed?.status).toBe('completed');
    expect(await claim(3_300)).toBeNull();

    await store.setAgentProviderEnabled(organizationId, runner.agent, true);
    expect(await claim(3_400)).toMatchObject({ id: second.run.id, project_id: 'project-2' });
  });

  it('claims different project folders concurrently and serializes a shared folder', async () => {
    const runner = await registerRunner();
    const first = await createTask(runner.id, 2_000);
    const shared = await createTask(runner.id, 2_100, { projectId: 'project-2' });
    const independent = await createTask(runner.id, 2_200, {
      projectId: 'project-2',
      sourceFolders: [{ path: '/workspace/other', primary: true }],
    });
    const claim = (now: number) =>
      store.claimNextRun({
        organizationId,
        runnerId: runner.id,
        now,
        leaseMs: AGENT_TASK_LEASE_MS,
      });

    expect(await claim(3_000)).toMatchObject({ id: first.run.id, project_id: projectId });
    expect(await claim(3_100)).toMatchObject({ id: independent.run.id, project_id: 'project-2' });
    expect(await claim(3_200)).toBeNull();
    await store.completeRun(projectId, runner.id, first.run.id, 1, { text: 'Done' }, 3_300);
    expect(await claim(3_400)).toMatchObject({ id: shared.run.id, project_id: 'project-2' });
  });

  it('binds source folders per runner computer and snapshots them with each task', async () => {
    const original = [
      { path: '/workspace/project', primary: true },
      { path: '/workspace/dun-1', primary: false },
    ];
    const updated = [
      { path: '/workspace/project', primary: true },
      { path: '/workspace/next', primary: false },
    ];
    expect(await store.listTaskSourceFolders(projectId)).toEqual([]);
    const runner = await registerRunner();
    await store.setTaskSourceFolders(projectId, 'device-1', original, 1_500);
    const { task } = await createTask(runner.id);
    expect(await store.listTaskSourceFolders(projectId)).toEqual([
      { device_id: 'device-1', folders: original },
    ]);
    await store.setTaskSourceFolders(projectId, 'device-1', updated, 9_000);
    expect(await store.listTaskSourceFolders(projectId)).toEqual([
      { device_id: 'device-1', folders: updated },
    ]);
    expect(await store.getTask(projectId, task.id)).toMatchObject({ source_folders: original });
    await store.setTaskSourceFolders(projectId, 'device-2', original, 9_500);
    expect(await store.listTaskSourceFolders(projectId)).toEqual([
      { device_id: 'device-1', folders: updated },
      { device_id: 'device-2', folders: original },
    ]);
    expect(await store.listTaskSourceFolders('another-project')).toEqual([]);

    // Reconfiguring the device's project folders applies to the next claimed run.
    const claimed = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 10_000,
      leaseMs: 60_000,
    });
    expect(claimed?.source_folders).toEqual(updated);
    expect(await store.getTask(projectId, task.id)).toMatchObject({ source_folders: updated });
  });

  it('persists task prompt attachments and includes them in the next claim', async () => {
    const runner = await registerRunner();
    const attachment = {
      id: 'atca_task',
      kind: 'image' as const,
      mime_type: 'image/png',
      size_bytes: 4,
      filename: 'header.png',
    };
    const { task } = await store.createTask({
      projectId,
      runnerId: runner.id,
      agent: 'claude',
      createdByType: 'user',
      createdById: 'user-1',
      prompt: 'Match the header to the screenshot.',
      attachments: [attachment],
      model: 'sonnet',
      reasoningEffort: null,
      contextRefs: [],
      sourceFolders: [{ path: '/workspace/project', primary: true }],
      now: 2_000,
    });
    expect(task.attachments).toEqual([attachment]);
    expect(await store.getTask(projectId, task.id)).toMatchObject({
      attachments: [attachment],
    });
    const claimed = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(claimed?.attachments).toEqual([attachment]);
  });

  it('registers a runner once per organization, device, and agent and bumps wake_seq on enqueue', async () => {
    const first = await registerRunner(1_000);
    const refreshedCapabilities: TaskRunnerCapabilities = {
      models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5', reasoning_efforts: ['low', 'high'] }],
      session_resume: true,
      model_discovery: { source: 'probe', reason: null },
    };
    await store.updateRunnerAcceptingTasks(organizationId, first.id, false, 2_000);
    await store.updateRunnerLaunchProfile(
      organizationId,
      first.id,
      { command: '/opt/claude', arguments: ['--verbose'] },
      3_000,
    );
    const second = await store.registerRunner({
      organizationId,
      deviceId: 'device-1',
      deviceName: 'renamed-macbook',
      agent: 'claude',
      agentVersion: '1.1.0',
      capabilities: refreshedCapabilities,
      credentialKeyId: 'key-2',
      agentCredentialKeyId: 'agent-key-2',
      now: 5_000,
    });
    expect(second.id).toBe(first.id);
    expect(second.device_name).toBe('renamed-macbook');
    expect(second.agent_version).toBe('1.1.0');
    expect(second.capabilities).toEqual(refreshedCapabilities);
    expect(second.last_seen_at).toBe(5_000);
    expect(second.wake_seq).toBe(0);
    expect(second.accepting_tasks).toBe(false);
    expect(second.launch_profile).toEqual({ command: '/opt/claude', arguments: ['--verbose'] });
    expect(second.credential_key_id).toBe('key-2');

    await createTask(first.id);
    const afterEnqueue = await store.getRunner(organizationId, first.id);
    expect(afterEnqueue?.wake_seq).toBe(1);

    const otherOrg = await store.registerRunner({
      organizationId: 'org-2',
      deviceId: 'device-1',
      deviceName: 'macbook',
      agent: 'claude',
      agentVersion: '1.0.0',
      capabilities,
      credentialKeyId: 'key-1',
      agentCredentialKeyId: 'agent-key-1',
      now: 1_000,
    });
    expect(otherOrg.id).not.toBe(first.id);
    expect(otherOrg.organization_id).toBe('org-2');
    expect(await store.getRunner(organizationId, otherOrg.id)).toBeNull();
    expect((await store.listRunners('org-2')).map((runner) => runner.id)).toEqual([otherOrg.id]);
  });

  it('returns the current launch profile with each claim without persisting it on runs', async () => {
    const runner = await registerRunner();
    await store.updateRunnerLaunchProfile(
      organizationId,
      runner.id,
      { command: '/opt/claude-v1', arguments: ['--one'] },
      1_500,
    );
    const first = await createTask(runner.id);
    const second = await createTask(runner.id, 2_100, {
      sourceFolders: [{ path: '/workspace/second', primary: true }],
    });
    const firstClaim = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(firstClaim).toMatchObject({
      id: first.run.id,
      launch_profile: { command: '/opt/claude-v1', arguments: ['--one'] },
    });
    expect(await store.getRun(projectId, first.run.id)).not.toHaveProperty('launch_profile');
    firstClaim!.launch_profile.arguments.push('--caller-only');
    expect((await store.getRunner(organizationId, runner.id))?.launch_profile.arguments).toEqual([
      '--one',
    ]);

    await store.completeRun(projectId, runner.id, first.run.id, 1, {}, 3_500);
    await store.updateRunnerLaunchProfile(
      organizationId,
      runner.id,
      { command: '/opt/claude-v2', arguments: ['--two'] },
      3_600,
    );
    const secondClaim = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 4_000,
      leaseMs: 60_000,
    });
    expect(secondClaim).toMatchObject({
      id: second.run.id,
      launch_profile: { command: '/opt/claude-v2', arguments: ['--two'] },
    });
    expect(await store.getRun(projectId, second.run.id)).not.toHaveProperty('launch_profile');
  });

  it('refuses paused and disconnected runners without allowing heartbeat reconnection', async () => {
    const runner = await registerRunner();
    await createTask(runner.id);
    await store.updateRunnerAcceptingTasks(organizationId, runner.id, false, 2_500);
    expect(await store.listRunnersForProject(projectId)).toEqual([]);
    expect(
      await store.claimNextRun({
        organizationId,
        runnerId: runner.id,
        now: 3_000,
        leaseMs: 60_000,
      }),
    ).toBeNull();

    await store.updateRunnerAcceptingTasks(organizationId, runner.id, true, 3_100);
    const disconnected = await store.disconnectRunnersForDevice(organizationId, 'device-1', 3_200);
    expect(disconnected.newlyDisconnected).toHaveLength(1);
    expect(disconnected.runners).toHaveLength(1);
    expect(await store.listRunners(organizationId)).toEqual([]);
    expect(await store.heartbeatRunner(organizationId, runner.id, 4_000)).toBeNull();
    expect(
      await store.claimNextRun({
        organizationId,
        runnerId: runner.id,
        now: 4_000,
        leaseMs: 60_000,
      }),
    ).toBeNull();
    const retried = await store.disconnectRunnersForDevice(organizationId, 'device-1', 4_500);
    expect(retried.newlyDisconnected).toEqual([]);
    expect(retried.runners).toEqual([
      expect.objectContaining({
        id: runner.id,
        credential_key_id: 'key-1',
        agent_credential_key_id: 'agent-key-1',
        disconnected_at: 3_200,
      }),
    ]);

    const reconnected = await registerRunner(5_000);
    expect(reconnected.id).toBe(runner.id);
    expect(reconnected.disconnected_at).toBeNull();
    expect(reconnected.status).toBe('online');
    expect((await store.listRunners(organizationId)).map((entry) => entry.id)).toEqual([runner.id]);
  });

  it('claims, reuses, finishes and expires checks without changing runner facts', async () => {
    const runner = await registerRunner();
    const pending = await store.requestRunnerCheck(organizationId, runner.id, 2_000);
    expect(pending).toMatchObject({ status: 'pending' });
    expect(pending).not.toHaveProperty('launch_profile');
    expect(await store.requestRunnerCheck(organizationId, runner.id, 2_100)).toMatchObject({
      id: pending!.id,
    });

    const heartbeat = await store.heartbeatRunner(organizationId, runner.id, 3_000);
    expect(heartbeat?.check).toMatchObject({ id: pending!.id, status: 'running' });
    expect(await store.requestRunnerCheck(organizationId, runner.id, 3_100)).toMatchObject({
      id: pending!.id,
      status: 'running',
    });
    const result = {
      checked_command: '/opt/claude',
      agent_version: '2.0.0',
      models: [{ id: 'fallback-model', label: 'Fallback', reasoning_efforts: [] }],
      model_source: 'fallback' as const,
      model_reason: 'Probe timed out',
    };
    const completed = await store.finishRunnerCheck({
      organizationId,
      runnerId: runner.id,
      checkId: pending!.id,
      result,
      error: null,
      now: 4_000,
    });
    expect(completed).toMatchObject({ status: 'completed', result, completed_at: 4_000 });
    expect(await store.getRunner(organizationId, runner.id)).toMatchObject({
      agent_version: runner.agent_version,
      capabilities: runner.capabilities,
      launch_profile: runner.launch_profile,
    });
    expect((await store.listLatestRunnerChecks(organizationId, [runner.id]))[0]).toMatchObject({
      id: pending!.id,
      status: 'completed',
      result,
    });
    expect(
      await store.finishRunnerCheck({
        organizationId,
        runnerId: runner.id,
        checkId: pending!.id,
        result: null,
        error: 'late failure',
        now: 4_100,
      }),
    ).toBeNull();

    const stale = await store.requestRunnerCheck(organizationId, runner.id, 5_000);
    const claimed = await store.heartbeatRunner(organizationId, runner.id, 5_100);
    expect(claimed?.check?.id).toBe(stale!.id);
    const replacement = await store.requestRunnerCheck(
      organizationId,
      runner.id,
      5_100 + TASK_RUNNER_CHECK_STALE_MS + 1,
    );
    expect(replacement!.id).not.toBe(stale!.id);
    expect(replacement).toMatchObject({ status: 'pending' });
  });

  it('claims queued runs atomically, moves the task to working, enforces capacity, and reclaims leases', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);

    const claimed = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: AGENT_TASK_LEASE_MS,
    });
    expect(claimed).toMatchObject({
      id: run.id,
      task_id: task.id,
      status: 'dispatched',
      attempts: 1,
      dispatched_at: 3_000,
      lease_expires_at: 3_000 + AGENT_TASK_LEASE_MS,
      context_refs: [{ kind: 'session', id: 'sess-1', label: 'Login trace' }],
      source_folders: [
        { path: '/workspace/project', primary: true },
        { path: '/workspace/dun-1', primary: false },
      ],
    });
    expect((await store.getTask(projectId, task.id))?.stage).toBe('working');

    const blocked = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_100,
      leaseMs: AGENT_TASK_LEASE_MS,
    });
    expect(blocked).toBeNull();

    const reclaimed = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_000 + AGENT_TASK_LEASE_MS,
      leaseMs: AGENT_TASK_LEASE_MS,
    });
    expect(reclaimed).toMatchObject({ id: run.id, status: 'dispatched', attempts: 2 });
  });

  it('streams idempotent messages and settles the run and task to review', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    const running = await store.markRunRunning(projectId, runner.id, run.id, 1, 3_500);
    expect(running?.status).toBe('running');

    const firstAppend = await store.appendMessages(projectId, runner.id, run.id, 1, [
      { seq: 1, kind: 'text', payload: { text: 'Working on it' }, now: 3_600 },
      { seq: 2, kind: 'tool_call', payload: { name: 'bash' }, now: 3_700 },
    ]);
    expect(firstAppend).toBe(2);
    const duplicateAppend = await store.appendMessages(projectId, runner.id, run.id, 1, [
      { seq: 2, kind: 'tool_call', payload: { name: 'bash' }, now: 3_800 },
      { seq: 3, kind: 'result', payload: { text: 'Done' }, now: 3_900 },
    ]);
    expect(duplicateAppend).toBe(1);

    const messages = await store.listMessages(projectId, run.id, { afterSeq: 1 });
    expect(messages.map((message) => message.seq)).toEqual([2, 3]);
    expect(messages.every((message) => message.run_id === run.id)).toBe(true);

    const completed = await store.completeRun(
      projectId,
      runner.id,
      run.id,
      1,
      { agent_session_id: 'sess-9' },
      4_000,
    );
    expect(completed).toMatchObject({
      status: 'completed',
      completed_at: 4_000,
      result: { agent_session_id: 'sess-9' },
    });
    expect((await store.getTask(projectId, task.id))?.stage).toBe('review');
    expect(
      await store.appendMessages(projectId, runner.id, run.id, 1, [
        { seq: 4, kind: 'text', payload: { text: 'late' }, now: 4_100 },
      ]),
    ).toBe(0);
  });

  it('persists the run session id from messages and settlement checkpoints and cascades task rows on project delete', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, run.id, 1, 3_500);

    await store.appendMessages(projectId, runner.id, run.id, 1, [
      { seq: 1, kind: 'session', payload: { cwd: '/workspace/project' }, now: 3_550 },
      {
        seq: 2,
        kind: 'session',
        payload: { cwd: '/workspace/project', agent_session_id: 'sess-live' },
        now: 3_560,
      },
    ]);
    expect((await store.getRun(projectId, run.id))?.agent_session_id).toBe('sess-live');

    await store.requestTaskCancel(projectId, task.id, 3_700);
    const cancelled = await store.failRun(
      projectId,
      runner.id,
      run.id,
      1,
      'agent_error',
      'stopped after cancel request',
      3_800,
      { agent_session_id: 'sess-live' },
    );
    expect(cancelled?.status).toBe('cancelled');
    expect(cancelled?.agent_session_id).toBe('sess-live');
    expect(cancelled?.result?.['agent_session_id']).toBe('sess-live');

    await store.addComment({
      projectId,
      taskId: task.id,
      kind: 'comment',
      authorType: 'user',
      authorId: 'user-1',
      body: 'Keep a note',
      now: 3_900,
    });
    const second = await store.enqueueRun({
      projectId,
      taskId: task.id,
      expectedStage: 'canceled',
      comment: null,
      run: {
        runnerId: runner.id,
        agent: runner.agent,
        model: null,
        reasoningEffort: null,
        prompt: 'Continue',
        resumeAgentSessionId: 'sess-live',
      },
      now: 4_000,
    });
    expect(second).not.toBeNull();
    if (second) {
      await store.claimNextRun({
        organizationId,
        runnerId: runner.id,
        now: 4_100,
        leaseMs: 60_000,
      });
      await store.markRunRunning(projectId, runner.id, second.run.id, 1, 4_150);
      const asked = await store.askRunQuestion({
        projectId,
        runnerId: runner.id,
        runId: second.run.id,
        attempt: 1,
        text: 'Which environment?',
        result: { agent_session_id: 'sess-question' },
        now: 4_200,
      });
      expect(asked?.run.agent_session_id).toBe('sess-question');
    }

    await client.execute('PRAGMA foreign_keys = ON');
    for (const table of [
      'agent_tasks',
      'agent_task_runs',
      'agent_task_messages',
      'agent_task_comments',
      'agent_task_questions',
      'task_runners',
    ]) {
      const seeded = await client.execute(`SELECT count(*) AS count FROM ${table}`);
      expect(Number(seeded.rows[0]?.['count'])).toBeGreaterThan(0);
    }
    const beforeDelete = await client.execute('SELECT count(*) AS count FROM agent_tasks');
    expect(Number(beforeDelete.rows[0]?.['count'])).toBe(1);
    await client.execute("DELETE FROM projects WHERE id = 'project-1'");
    for (const table of [
      'agent_tasks',
      'agent_task_runs',
      'agent_task_messages',
      'agent_task_comments',
      'agent_task_questions',
    ]) {
      const result = await client.execute(`SELECT count(*) AS count FROM ${table}`);
      expect(Number(result.rows[0]?.['count'])).toBe(0);
    }
    const remainingRunners = await client.execute('SELECT count(*) AS count FROM task_runners');
    expect(Number(remainingRunners.rows[0]?.['count'])).toBe(1);
  });

  it('records follow-up runs with the team thread and moves through review and acceptance', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.completeRun(projectId, runner.id, run.id, 1, { text: 'First attempt' }, 4_000);

    const attachment = {
      id: 'atca_1',
      kind: 'image' as const,
      mime_type: 'image/png',
      size_bytes: 4,
      filename: 'currency.png',
    };
    const comment = await store.addComment({
      projectId,
      taskId: task.id,
      kind: 'comment',
      authorType: 'user',
      authorId: 'user-2',
      body: 'Also cover UTC+8.',
      attachments: [attachment],
      now: 4_500,
    });
    expect(comment?.body).toBe('Also cover UTC+8.');
    expect(comment?.attachments).toEqual([attachment]);

    const rejected = await store.enqueueRun({
      projectId,
      taskId: task.id,
      expectedStage: 'review',
      comment: {
        kind: 'rejection',
        authorType: 'user',
        authorId: 'user-1',
        body: 'Add a regression test.',
        attachments: [attachment],
      },
      run: {
        runnerId: runner.id,
        agent: 'claude',
        model: 'sonnet',
        reasoningEffort: null,
        prompt:
          'Fix the failing test\n\nFollow-up from the team (oldest first):\n- Team comment: Also cover UTC+8.\n- Requested changes: Add a regression test.',
      },
      now: 5_000,
    });
    expect(rejected?.task.stage).toBe('queued');
    expect(rejected?.comment).toMatchObject({
      kind: 'rejection',
      body: 'Add a regression test.',
      attachments: [attachment],
    });
    expect(rejected?.run).toMatchObject({ status: 'queued', task_id: task.id });

    expect(
      await store.enqueueRun({
        projectId,
        taskId: task.id,
        expectedStage: 'review',
        comment: null,
        run: {
          runnerId: runner.id,
          agent: 'claude',
          model: null,
          reasoningEffort: null,
          prompt: 'x',
        },
        now: 5_100,
      }),
    ).toBeNull();

    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 5_500, leaseMs: 60_000 });
    expect((await store.getTask(projectId, task.id))?.stage).toBe('working');
    const secondRun = (await store.listRuns(projectId, task.id)).at(-1)!;
    expect(secondRun.status).toBe('dispatched');
    await store.completeRun(
      projectId,
      runner.id,
      secondRun.id,
      1,
      { text: 'Second attempt' },
      6_000,
    );

    const accepted = await store.acceptTask({
      projectId,
      taskId: task.id,
      actorType: 'user',
      actorId: 'user-1',
      comment: 'Looks good.',
      now: 7_000,
    });
    expect(accepted?.task).toMatchObject({
      stage: 'accepted',
      accepted_at: 7_000,
      accepted_by_type: 'user',
      accepted_by_id: 'user-1',
    });
    expect(accepted?.comment?.body).toBe('Looks good.');
    expect(
      await store.acceptTask({
        projectId,
        taskId: task.id,
        actorType: 'user',
        actorId: 'user-1',
        comment: null,
        now: 7_100,
      }),
    ).toBeNull();

    const comments = await store.listComments(projectId, task.id);
    expect(comments.map((entry) => entry.kind)).toEqual(['comment', 'rejection', 'comment']);
    expect(comments[0]?.attachments).toEqual([attachment]);
    expect(comments[1]?.attachments).toEqual([attachment]);
  });

  it('asks a question, resumes with the answer, and keeps question history', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, run.id, 1, 3_100);

    const asked = await store.askRunQuestion({
      projectId,
      runnerId: runner.id,
      runId: run.id,
      attempt: 1,
      text: 'Which timezone should I reproduce with?',
      result: { text: 'Need a decision.' },
      now: 3_500,
    });
    expect(asked?.run).toMatchObject({ status: 'completed', result: { text: 'Need a decision.' } });
    expect(asked?.question).toMatchObject({
      status: 'open',
      text: 'Which timezone should I reproduce with?',
      run_id: run.id,
    });
    expect(asked?.task.stage).toBe('needs_input');
    expect((await store.listOpenQuestions(projectId, [task.id])).map((q) => q.id)).toEqual([
      asked!.question.id,
    ]);

    const answerAttachment = {
      id: 'atca_answer',
      kind: 'image' as const,
      mime_type: 'image/png',
      size_bytes: 8,
      filename: 'answer.png',
    };
    const answered = await store.answerQuestion({
      projectId,
      taskId: task.id,
      questionId: asked!.question.id,
      answer: 'UTC+8',
      attachments: [answerAttachment],
      answeredByType: 'user',
      answeredById: 'user-2',
      run: {
        runnerId: runner.id,
        agent: 'claude',
        model: 'sonnet',
        reasoningEffort: null,
        prompt: 'x with answer',
      },
      now: 4_000,
    });
    expect(answered?.question).toMatchObject({
      status: 'answered',
      answer: 'UTC+8',
      answer_attachments: [answerAttachment],
      answered_by_type: 'user',
      answered_by_id: 'user-2',
      answered_at: 4_000,
    });
    expect(answered?.task.stage).toBe('queued');
    expect(answered?.run).toMatchObject({ status: 'queued', task_id: task.id });
    expect(await store.listOpenQuestions(projectId, [task.id])).toEqual([]);

    const claimedSecond = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 4_500,
      leaseMs: 60_000,
    });
    expect(claimedSecond?.id).toBe(answered!.run.id);
    expect(claimedSecond?.attachments).toEqual([answerAttachment]);
    await store.markRunRunning(projectId, runner.id, answered!.run.id, 1, 4_600);
    const askedAgain = await store.askRunQuestion({
      projectId,
      runnerId: runner.id,
      runId: answered!.run.id,
      attempt: 1,
      text: 'Second question?',
      result: {},
      now: 4_700,
    });
    expect(askedAgain?.question.status).toBe('open');
    expect(
      (await store.listQuestions(projectId, task.id)).map((question) => question.status),
    ).toEqual(['answered', 'open']);
    expect((await store.listOpenQuestions(projectId, [task.id])).map((q) => q.id)).toEqual([
      askedAgain!.question.id,
    ]);
    expect(
      await store.answerQuestion({
        projectId,
        taskId: task.id,
        questionId: asked!.question.id,
        answer: 'again',
        answeredByType: 'user',
        answeredById: 'user-2',
        run: {
          runnerId: runner.id,
          agent: 'claude',
          model: null,
          reasoningEffort: null,
          prompt: 'x',
        },
        now: 4_800,
      }),
    ).toBeNull();
  });

  it('leaves the answer unrecorded when the task leaves needs_input before the answer lands', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, run.id, 1, 3_100);
    const asked = await store.askRunQuestion({
      projectId,
      runnerId: runner.id,
      runId: run.id,
      attempt: 1,
      text: 'Which timezone?',
      result: {},
      now: 3_500,
    });
    // Simulate a concurrent transition that moved the task while the question stayed open.
    await client.execute({
      sql: 'UPDATE agent_tasks SET stage = ? WHERE project_id = ? AND id = ?',
      args: ['canceled', projectId, task.id],
    });

    const answered = await store.answerQuestion({
      projectId,
      taskId: task.id,
      questionId: asked!.question.id,
      answer: 'UTC+8',
      answeredByType: 'user',
      answeredById: 'user-2',
      run: {
        runnerId: runner.id,
        agent: 'claude',
        model: null,
        reasoningEffort: null,
        prompt: 'x',
      },
      now: 4_000,
    });
    expect(answered).toBeNull();
    expect((await store.listQuestions(projectId, task.id)).map((q) => q.status)).toEqual(['open']);
    expect(await store.listRuns(projectId, task.id)).toHaveLength(1);
    expect((await store.getTask(projectId, task.id))?.stage).toBe('canceled');
    expect((await store.getRunner(organizationId, runner.id))?.wake_seq).toBe(1);
  });

  it('rewrites a stored question answer without moving the task or queueing a run', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, run.id, 1, 3_100);
    const asked = await store.askRunQuestion({
      projectId,
      runnerId: runner.id,
      runId: run.id,
      attempt: 1,
      text: 'Which timezone?',
      result: {},
      now: 3_500,
    });
    const answered = await store.answerQuestion({
      projectId,
      taskId: task.id,
      questionId: asked!.question.id,
      answer: 'UTC',
      answeredByType: 'user',
      answeredById: 'user-1',
      run: {
        runnerId: runner.id,
        agent: 'claude',
        model: null,
        reasoningEffort: null,
        prompt: 'x',
      },
      now: 4_000,
    });
    expect(answered?.task.stage).toBe('queued');

    const corrected = await store.updateQuestionAnswer({
      projectId,
      taskId: task.id,
      questionId: asked!.question.id,
      answer: 'UTC+8',
      answeredByType: 'user',
      answeredById: 'user-2',
      answeredAt: 5_000,
    });
    expect(corrected).toMatchObject({
      answer: 'UTC+8',
      answered_by_type: 'user',
      answered_by_id: 'user-2',
      answered_at: 5_000,
    });
    const questions = await store.listQuestions(projectId, task.id);
    expect(questions[0]).toMatchObject({ answer: 'UTC+8' });
    expect((await store.listRuns(projectId, task.id)).length).toBe(2);
    expect((await store.getTask(projectId, task.id))?.stage).toBe('queued');
    expect(
      await store.updateQuestionAnswer({
        projectId,
        taskId: task.id,
        questionId: 'missing',
        answer: 'x',
        answeredByType: 'user',
        answeredById: 'user-1',
        answeredAt: 6_000,
      }),
    ).toBeNull();
  });

  it('defers cancellation of running work to the runner heartbeat and honours the ack', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, run.id, 1, 3_500);

    const requested = await store.requestTaskCancel(projectId, task.id, 4_000);
    expect(requested?.task.stage).toBe('working');
    expect(requested?.run).toMatchObject({ status: 'running', cancel_requested_at: 4_000 });

    const heartbeat = await store.heartbeatRunner(organizationId, runner.id, 4_100);
    expect(heartbeat?.cancelRunIds).toEqual([run.id]);

    const acked = await store.cancelRunAck(projectId, runner.id, run.id, 1, 4_200);
    expect(acked?.status).toBe('cancelled');
    expect((await store.getTask(projectId, task.id))?.stage).toBe('canceled');
  });

  it('honours a pending cancel request when the runner reports a question or completion', async () => {
    const runner = await registerRunner(1_000);
    const first = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, first.run.id, 1, 3_500);
    await store.requestTaskCancel(projectId, first.task.id, 4_000);

    expect(
      await store.askRunQuestion({
        projectId,
        runnerId: runner.id,
        runId: first.run.id,
        attempt: 1,
        text: 'Which one?',
        result: {},
        now: 4_100,
      }),
    ).toBeNull();
    expect((await store.getRun(projectId, first.run.id))?.status).toBe('cancelled');
    expect((await store.getTask(projectId, first.task.id))?.stage).toBe('canceled');
    expect(await store.listQuestions(projectId, first.task.id)).toEqual([]);

    const second = await createTask(runner.id, 5_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 5_100, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, second.run.id, 1, 5_200);
    await store.requestTaskCancel(projectId, second.task.id, 5_300);
    const completed = await store.completeRun(
      projectId,
      runner.id,
      second.run.id,
      1,
      { text: 'done' },
      5_400,
    );
    expect(completed?.status).toBe('cancelled');
    expect((await store.getTask(projectId, second.task.id))?.stage).toBe('canceled');
  });

  it('lists runners in registration order regardless of heartbeat recency', async () => {
    const first = await registerRunner(1_000);
    const second = await store.registerRunner({
      organizationId,
      deviceId: 'device-2',
      deviceName: 'build-server',
      agent: 'codex',
      agentVersion: '2.0.0',
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'Not reported.' },
      },
      credentialKeyId: 'key-1',
      agentCredentialKeyId: 'agent-key-1',
      now: 1_001,
    });
    await store.heartbeatRunner(organizationId, second.id, 9_000);

    const runners = await store.listRunners(organizationId);
    expect(runners.map((runner) => runner.id)).toEqual([first.id, second.id]);
  });

  it('cancels queued work immediately, withdraws open questions, and isolates runs by runner', async () => {
    const runner = await registerRunner(1_000);
    const otherRunner = await store.registerRunner({
      organizationId,
      deviceId: 'device-2',
      deviceName: 'build-server',
      agent: 'codex',
      agentVersion: '2.0.0',
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'Not reported.' },
      },
      credentialKeyId: 'key-1',
      agentCredentialKeyId: 'agent-key-1',
      now: 1_000,
    });
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.askRunQuestion({
      projectId,
      runnerId: runner.id,
      runId: run.id,
      attempt: 1,
      text: 'Which one?',
      result: {},
      now: 3_500,
    });

    expect(await store.markRunRunning(projectId, otherRunner.id, run.id, 3_500)).toBeNull();
    expect(await store.completeRun(projectId, otherRunner.id, run.id, 1, {}, 3_500)).toBeNull();

    const cancelled = await store.requestTaskCancel(projectId, task.id, 4_000);
    expect(cancelled?.task).toMatchObject({ stage: 'canceled' });
    expect((await store.listQuestions(projectId, task.id)).map((q) => q.status)).toEqual([
      'withdrawn',
    ]);

    const offline = await store
      .markRunnerOffline(organizationId, otherRunner.id, 5_000)
      .then(() => store.getRunner(organizationId, otherRunner.id));
    expect(offline?.status).toBe('offline');
  });

  it('settles cancellations the runner never acknowledges and releases offline runs', async () => {
    const runner = await registerRunner(1_000);
    const cancelTask = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, cancelTask.run.id, 1, 3_500);
    await store.requestTaskCancel(projectId, cancelTask.task.id, 4_000);
    await store.reconcileOrganizationTasks(organizationId, 4_000 + 30_000);
    expect((await store.getTask(projectId, cancelTask.task.id))?.stage).toBe('canceled');
    expect((await store.getRun(projectId, cancelTask.run.id))?.status).toBe('cancelled');

    const offlineCancel = await createTask(runner.id, 10_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 10_100, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, offlineCancel.run.id, 1, 10_200);
    await store.markRunnerOffline(organizationId, runner.id, 10_300);
    const cancelled = await store.requestTaskCancel(projectId, offlineCancel.task.id, 10_400);
    expect(cancelled?.task.stage).toBe('canceled');
    expect(cancelled?.run?.status).toBe('cancelled');

    await store.heartbeatRunner(organizationId, runner.id, 20_000);
    const lost = await createTask(runner.id, 21_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 21_100, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, lost.run.id, 1, 21_200);
    await store.reconcileProjectTasks(projectId, 21_300 + 5 * 60_000);
    expect((await store.getTask(projectId, lost.task.id))?.stage).toBe('needs_input');
    expect((await store.getRun(projectId, lost.run.id))?.failure_reason).toBe('runner_lost');
  });

  it('rejects reports from a superseded attempt after a lease re-claim', async () => {
    const runner = await registerRunner(1_000);
    const { run } = await createTask(runner.id, 2_000);
    const first = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(first?.attempts).toBe(1);
    const second = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 63_000,
      leaseMs: 60_000,
    });
    expect(second).toMatchObject({ id: run.id, attempts: 2, status: 'dispatched' });

    expect(await store.markRunRunning(projectId, runner.id, run.id, 1, 63_100)).toBeNull();
    expect(
      await store.appendMessages(projectId, runner.id, run.id, 1, [
        { seq: 1, kind: 'text', payload: { text: 'stale' }, now: 63_200 },
      ]),
    ).toBe(0);
    expect(
      await store.askRunQuestion({
        projectId,
        runnerId: runner.id,
        runId: run.id,
        attempt: 1,
        text: 'Stale question?',
        result: {},
        now: 63_300,
      }),
    ).toBeNull();
    expect(
      await store.completeRun(projectId, runner.id, run.id, 1, { text: 'stale' }, 63_400),
    ).toBeNull();
    expect(
      await store.failRun(projectId, runner.id, run.id, 1, 'agent_error', 'stale', 63_500),
    ).toBeNull();
    expect(await store.cancelRunAck(projectId, runner.id, run.id, 1, 63_600)).toBeNull();
    expect((await store.getRun(projectId, run.id))?.status).toBe('dispatched');

    await store.markRunRunning(projectId, runner.id, run.id, 2, 64_000);
    expect(
      await store.appendMessages(projectId, runner.id, run.id, 2, [
        { seq: 1, kind: 'text', payload: { text: 'current' }, now: 64_100 },
      ]),
    ).toBe(1);
    const completed = await store.completeRun(
      projectId,
      runner.id,
      run.id,
      2,
      { text: 'done' },
      64_200,
    );
    expect(completed?.status).toBe('completed');
  });

  it('serializes tasks that share one primary folder on the same computer', async () => {
    const runnerOne = await registerRunner(1_000);
    const runnerTwo = await store.registerRunner({
      organizationId,
      deviceId: 'device-1',
      deviceName: 'macbook',
      agent: 'codex',
      agentVersion: '1.0.0',
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'Not reported.' },
      },
      credentialKeyId: 'key-1',
      agentCredentialKeyId: 'agent-key-1',
      now: 1_000,
    });
    await store.setTaskSourceFolders(
      projectId,
      'device-1',
      [{ path: '/workspace/project', primary: true }],
      1_500,
    );
    const first = await createTask(runnerOne.id, 2_000);
    const second = await createTask(runnerTwo.id, 2_100);

    const claimedFirst = await store.claimNextRun({
      organizationId,
      runnerId: runnerOne.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(claimedFirst?.task_id).toBe(first.task.id);
    expect(
      await store.claimNextRun({
        organizationId,
        runnerId: runnerTwo.id,
        now: 3_100,
        leaseMs: 60_000,
      }),
    ).toBeNull();

    await store.completeRun(projectId, runnerOne.id, first.run.id, 1, { text: 'done' }, 4_000);
    const claimedSecond = await store.claimNextRun({
      organizationId,
      runnerId: runnerTwo.id,
      now: 4_100,
      leaseMs: 60_000,
    });
    expect(claimedSecond?.task_id).toBe(second.task.id);
  });

  it('claims queued runs across projects of the same organization', async () => {
    const runner = await registerRunner(1_000);
    const first = await createTask(runner.id, 2_000);
    const second = await store.createTask({
      projectId: 'project-2',
      runnerId: runner.id,
      agent: 'claude',
      createdByType: 'user',
      createdById: 'user-1',
      prompt: 'Second project work',
      model: 'sonnet',
      reasoningEffort: 'high',
      contextRefs: [],
      sourceFolders: [{ path: '/workspace/project', primary: true }],
      now: 2_100,
    });
    const claimedFirst = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(claimedFirst).toMatchObject({ task_id: first.task.id, project_id: projectId });
    await store.completeRun(projectId, runner.id, first.run.id, 1, { text: 'done' }, 3_500);
    const claimedSecond = await store.claimNextRun({
      organizationId,
      runnerId: runner.id,
      now: 4_000,
      leaseMs: 60_000,
    });
    expect(claimedSecond).toMatchObject({
      task_id: second.task.id,
      project_id: 'project-2',
    });
  });

  it('queues follow-ups and atomically turns the oldest into the next run', async () => {
    const runner = await registerRunner(1_000);
    const nextRunner = await store.registerRunner({
      organizationId,
      deviceId: 'device-1',
      deviceName: 'macbook',
      agent: 'codex',
      agentVersion: null,
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'Not reported.' },
      },
      credentialKeyId: 'key-1',
      agentCredentialKeyId: 'agent-key-1',
      now: 1_000,
    });
    const selection = { runner_id: nextRunner.id, model: null, reasoning_effort: null };
    const { task, run } = await createTask(runner.id, 2_000);
    const first = await store.addQueuedFollowUp({
      projectId,
      taskId: task.id,
      authorType: 'user',
      authorId: 'user-1',
      body: 'Follow up one',
      attachments: [],
      selection,
      now: 2_100,
    });
    const second = await store.addQueuedFollowUp({
      projectId,
      taskId: task.id,
      authorType: 'user',
      authorId: 'user-1',
      body: 'Follow up two',
      attachments: [],
      now: 2_200,
    });
    expect(first).toMatchObject({ task_id: task.id, body: 'Follow up one', selection });
    expect(second).toMatchObject({ task_id: task.id, body: 'Follow up two' });
    expect((await store.listQueuedFollowUps(projectId, task.id)).map((item) => item.body)).toEqual([
      'Follow up one',
      'Follow up two',
    ]);
    expect(
      (
        await store.updateQueuedFollowUp({
          projectId,
          taskId: task.id,
          followUpId: first!.id,
          body: 'Follow up one (edited)',
          now: 2_300,
        })
      )?.body,
    ).toBe('Follow up one (edited)');
    expect((await store.listQueuedFollowUps(projectId, task.id))[0]?.selection).toEqual(selection);

    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.completeRun(projectId, runner.id, run.id, 1, { text: 'done' }, 4_000);

    const enqueueInput = {
      projectId,
      taskId: task.id,
      followUpId: first!.id,
      expectedStage: 'review' as const,
      comment: {
        kind: 'comment' as const,
        authorType: 'user',
        authorId: 'user-1',
        body: 'Follow up one (edited)',
        attachments: [],
      },
      run: {
        runnerId: nextRunner.id,
        agent: 'codex',
        model: null,
        reasoningEffort: null,
        prompt: 'next prompt',
        resumeAgentSessionId: null,
      },
      now: 5_000,
    };
    // Wrong stage leaves the queue untouched.
    expect(
      await store.enqueueQueuedFollowUp({ ...enqueueInput, expectedStage: 'needs_input' }),
    ).toBeNull();
    expect(await store.listQueuedFollowUps(projectId, task.id)).toHaveLength(2);

    const enqueued = await store.enqueueQueuedFollowUp(enqueueInput);
    expect(enqueued?.task.stage).toBe('queued');
    expect(enqueued?.run).toMatchObject({ prompt: 'next prompt', status: 'queued' });
    expect(enqueued?.comment.body).toBe('Follow up one (edited)');
    expect((await store.listQueuedFollowUps(projectId, task.id)).map((item) => item.body)).toEqual([
      'Follow up two',
    ]);
    expect((await store.listRuns(projectId, task.id)).map((entry) => entry.id)).toContain(
      enqueued!.run.id,
    );
    expect((await store.listComments(projectId, task.id)).map((entry) => entry.body)).toEqual([
      'Follow up one (edited)',
    ]);
    // The consumed follow-up cannot be enqueued twice.
    expect(
      await store.enqueueQueuedFollowUp({
        ...enqueueInput,
        expectedStage: 'queued',
        run: { ...enqueueInput.run, prompt: 'duplicate' },
      }),
    ).toBeNull();
    expect(await store.removeQueuedFollowUp(projectId, task.id, second!.id)).toBe(true);
    expect(await store.listQueuedFollowUps(projectId, task.id)).toEqual([]);

    await store.setTaskSourceFolders(
      projectId,
      'device-1',
      [{ path: '/workspace/new-project', primary: true }],
      5_100,
    );
    const claimed = await store.claimNextRun({
      organizationId,
      runnerId: nextRunner.id,
      now: 6_000,
      leaseMs: 60_000,
    });
    expect(claimed).toMatchObject({
      id: enqueued?.run.id,
      runner_id: nextRunner.id,
      source_folders: task.source_folders,
    });
  });

  it('pages tasks by attention priority and searches prompts and comments', async () => {
    const runner = await registerRunner(1_000);
    const createNamed = (prompt: string, now: number) =>
      store.createTask({
        projectId,
        runnerId: runner.id,
        agent: 'claude',
        createdByType: 'user',
        createdById: 'user-1',
        prompt,
        model: 'sonnet',
        reasoningEffort: null,
        contextRefs: [],
        sourceFolders: [{ path: '/workspace/project', primary: true }],
        now,
      });
    const needsHelp = await createNamed('Needs help', 2_000);
    const review = await createNamed('Review docs', 2_100);
    const accepted = await createNamed('Accepted work', 2_200);
    const queued = await createNamed('Build search', 2_300);

    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.failRun(projectId, runner.id, needsHelp.run.id, 1, 'agent_error', 'boom', 3_100);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 4_000, leaseMs: 60_000 });
    await store.completeRun(projectId, runner.id, review.run.id, 1, { text: 'ok' }, 4_100);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 5_000, leaseMs: 60_000 });
    await store.completeRun(projectId, runner.id, accepted.run.id, 1, { text: 'ok' }, 5_100);
    await store.acceptTask({
      projectId,
      taskId: accepted.task.id,
      actorType: 'user',
      actorId: 'user-1',
      comment: null,
      now: 5_200,
    });
    expect((await store.getTask(projectId, queued.task.id))?.stage).toBe('queued');

    const firstPage = await store.listTaskPage(projectId, { limit: 2 });
    expect(firstPage.tasks.map((task) => task.id)).toEqual([needsHelp.task.id, review.task.id]);
    expect(firstPage.nextCursor).toBeTruthy();
    const secondPage = await store.listTaskPage(projectId, {
      limit: 2,
      cursor: firstPage.nextCursor!,
    });
    expect(secondPage.tasks.map((task) => task.id)).toEqual([queued.task.id, accepted.task.id]);
    expect(secondPage.nextCursor).toBeNull();
    expect(await store.listTaskPage(projectId, { limit: 2, cursor: 'not-a-cursor' })).toEqual({
      tasks: [],
      nextCursor: null,
    });

    await store.addComment({
      projectId,
      taskId: review.task.id,
      kind: 'comment',
      authorType: 'user',
      authorId: 'user-1',
      body: 'Search indexing notes',
      now: 6_000,
    });
    const matches = await store.listTaskPage(projectId, { query: 'SEARCH' });
    expect(matches.tasks.map((task) => task.id)).toEqual([review.task.id, queued.task.id]);
    expect((await store.listTaskPage(projectId, { query: '100% literal' })).tasks).toEqual([]);
  });

  it('lists messages across every run of a task in chronological order', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.appendMessages(projectId, runner.id, run.id, 1, [
      { seq: 1, kind: 'text', payload: { text: 'one' }, now: 3_100 },
      { seq: 2, kind: 'text', payload: { text: 'two' }, now: 3_200 },
    ]);
    await store.completeRun(projectId, runner.id, run.id, 1, { text: 'done' }, 3_300);
    const next = await store.enqueueRun({
      projectId,
      taskId: task.id,
      expectedStage: 'review',
      comment: null,
      run: {
        runnerId: runner.id,
        agent: 'claude',
        model: 'sonnet',
        reasoningEffort: null,
        prompt: 'second prompt',
        resumeAgentSessionId: null,
      },
      now: 4_000,
    });
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 5_000, leaseMs: 60_000 });
    await store.appendMessages(projectId, runner.id, next!.run.id, 1, [
      { seq: 1, kind: 'text', payload: { text: 'three' }, now: 5_100 },
    ]);
    const all = await store.listTaskMessages(projectId, task.id, { limit: 10 });
    expect(all.map((message) => message.payload['text'])).toEqual(['one', 'two', 'three']);
    const latestTwo = await store.listTaskMessages(projectId, task.id, { limit: 2 });
    expect(latestTwo.map((message) => message.payload['text'])).toEqual(['two', 'three']);
  });

  it('lists latest runs and filters tasks by stage group', async () => {
    const runner = await registerRunner(1_000);
    const first = await createTask(runner.id, 2_000);
    const second = await createTask(runner.id, 2_500);
    await store.claimNextRun({ organizationId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.completeRun(projectId, runner.id, first.run.id, 1, { text: 'done' }, 4_000);

    const latest = await store.listLatestRuns(projectId, [first.task.id, second.task.id]);
    expect(latest).toHaveLength(2);
    expect(latest.find((entry) => entry.task_id === first.task.id)).toMatchObject({
      status: 'completed',
    });
    expect(latest.find((entry) => entry.task_id === second.task.id)).toMatchObject({
      status: 'queued',
    });

    const inReview = await store.listTasks(projectId, { stages: ['review'] });
    expect(inReview.map((task) => task.id)).toEqual([first.task.id]);
    const queued = await store.listTasks(projectId, { stages: ['queued'] });
    expect(queued.map((task) => task.id)).toEqual([second.task.id]);
    const all = await store.listTasks(projectId);
    expect(all.map((task) => task.id).sort()).toEqual([first.task.id, second.task.id].sort());
  });
});
