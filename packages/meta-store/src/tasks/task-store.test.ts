import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, type Client } from '@libsql/client';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_TASK_LEASE_MS, type TaskRunnerCapabilities } from '@provon/tasks/tasks';
import { createMetaDb } from '../db/meta-db.js';
import { DrizzleTaskStore } from './task-store.js';

const projectId = 'project-1';
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

const capabilities: TaskRunnerCapabilities = {
  models: [{ id: 'sonnet', label: 'Sonnet', reasoning_efforts: ['low', 'high'] }],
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
     VALUES ('org-1', 'org-1', 'Org', 1, 1);
     INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
     VALUES ('project-1', 'org-1', 'project-1', 'Project', 1, 1);`,
  );
  store = new DrizzleTaskStore(createMetaDb(client) as never);
});

afterEach(() => {
  client.close();
  rmSync(dbPath, { force: true });
});

async function registerRunner(now = 1_000) {
  return store.registerRunner({
    projectId,
    deviceId: 'device-1',
    deviceName: 'macbook',
    agent: 'claude',
    agentVersion: '1.0.0',
    capabilities,
    now,
  });
}

async function createTask(runnerId: string, now = 2_000) {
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
  });
}

describe('DrizzleTaskStore', () => {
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
      projectId,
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
      projectId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(claimed?.attachments).toEqual([attachment]);
  });

  it('registers a runner once per project, device, and agent and bumps wake_seq on enqueue', async () => {
    const first = await registerRunner(1_000);
    const second = await store.registerRunner({
      projectId,
      deviceId: 'device-1',
      deviceName: 'renamed-macbook',
      agent: 'claude',
      agentVersion: '1.1.0',
      capabilities,
      now: 5_000,
    });
    expect(second.id).toBe(first.id);
    expect(second.device_name).toBe('renamed-macbook');
    expect(second.agent_version).toBe('1.1.0');
    expect(second.last_seen_at).toBe(5_000);
    expect(second.wake_seq).toBe(0);

    await createTask(first.id);
    const afterEnqueue = await store.getRunner(projectId, first.id);
    expect(afterEnqueue?.wake_seq).toBe(1);
  });

  it('claims queued runs atomically, moves the task to working, enforces capacity, and reclaims leases', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);

    const claimed = await store.claimNextRun({
      projectId,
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
      projectId,
      runnerId: runner.id,
      now: 3_100,
      leaseMs: AGENT_TASK_LEASE_MS,
    });
    expect(blocked).toBeNull();

    const reclaimed = await store.claimNextRun({
      projectId,
      runnerId: runner.id,
      now: 3_000 + AGENT_TASK_LEASE_MS,
      leaseMs: AGENT_TASK_LEASE_MS,
    });
    expect(reclaimed).toMatchObject({ id: run.id, status: 'dispatched', attempts: 2 });
  });

  it('streams idempotent messages and settles the run and task to review', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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

  it('persists the run session id from messages and settlement checkpoints and cascades on project delete', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
      await store.claimNextRun({ projectId, runnerId: runner.id, now: 4_100, leaseMs: 60_000 });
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
      'task_runners',
    ]) {
      const result = await client.execute(`SELECT count(*) AS count FROM ${table}`);
      expect(Number(result.rows[0]?.['count'])).toBe(0);
    }
  });

  it('records follow-up runs with the team thread and moves through review and acceptance', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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

    await store.claimNextRun({ projectId, runnerId: runner.id, now: 5_500, leaseMs: 60_000 });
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
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
      projectId,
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
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
    expect((await store.getRunner(projectId, runner.id))?.wake_seq).toBe(1);
  });

  it('rewrites a stored question answer without moving the task or queueing a run', async () => {
    const runner = await registerRunner(1_000);
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, run.id, 1, 3_500);

    const requested = await store.requestTaskCancel(projectId, task.id, 4_000);
    expect(requested?.task.stage).toBe('working');
    expect(requested?.run).toMatchObject({ status: 'running', cancel_requested_at: 4_000 });

    const heartbeat = await store.heartbeatRunner(projectId, runner.id, 4_100);
    expect(heartbeat?.cancelRunIds).toEqual([run.id]);

    const acked = await store.cancelRunAck(projectId, runner.id, run.id, 1, 4_200);
    expect(acked?.status).toBe('cancelled');
    expect((await store.getTask(projectId, task.id))?.stage).toBe('canceled');
  });

  it('honours a pending cancel request when the runner reports a question or completion', async () => {
    const runner = await registerRunner(1_000);
    const first = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 5_100, leaseMs: 60_000 });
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
      projectId,
      deviceId: 'device-2',
      deviceName: 'build-server',
      agent: 'codex',
      agentVersion: '2.0.0',
      capabilities: { models: [] },
      now: 1_001,
    });
    await store.heartbeatRunner(projectId, second.id, 9_000);

    const runners = await store.listRunners(projectId);
    expect(runners.map((runner) => runner.id)).toEqual([first.id, second.id]);
  });

  it('cancels queued work immediately, withdraws open questions, and isolates runs by runner', async () => {
    const runner = await registerRunner(1_000);
    const otherRunner = await store.registerRunner({
      projectId,
      deviceId: 'device-2',
      deviceName: 'build-server',
      agent: 'codex',
      agentVersion: '2.0.0',
      capabilities: { models: [] },
      now: 1_000,
    });
    const { task, run } = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
      .markRunnerOffline(projectId, otherRunner.id, 5_000)
      .then(() => store.getRunner(projectId, otherRunner.id));
    expect(offline?.status).toBe('offline');
  });

  it('settles cancellations the runner never acknowledges and releases offline runs', async () => {
    const runner = await registerRunner(1_000);
    const cancelTask = await createTask(runner.id, 2_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, cancelTask.run.id, 1, 3_500);
    await store.requestTaskCancel(projectId, cancelTask.task.id, 4_000);
    await store.reconcileProjectTasks(projectId, 4_000 + 30_000);
    expect((await store.getTask(projectId, cancelTask.task.id))?.stage).toBe('canceled');
    expect((await store.getRun(projectId, cancelTask.run.id))?.status).toBe('cancelled');

    const offlineCancel = await createTask(runner.id, 10_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 10_100, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, offlineCancel.run.id, 1, 10_200);
    await store.markRunnerOffline(projectId, runner.id, 10_300);
    const cancelled = await store.requestTaskCancel(projectId, offlineCancel.task.id, 10_400);
    expect(cancelled?.task.stage).toBe('canceled');
    expect(cancelled?.run?.status).toBe('cancelled');

    await store.heartbeatRunner(projectId, runner.id, 20_000);
    const lost = await createTask(runner.id, 21_000);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 21_100, leaseMs: 60_000 });
    await store.markRunRunning(projectId, runner.id, lost.run.id, 1, 21_200);
    await store.reconcileProjectTasks(projectId, 21_300 + 5 * 60_000);
    expect((await store.getTask(projectId, lost.task.id))?.stage).toBe('needs_input');
    expect((await store.getRun(projectId, lost.run.id))?.failure_reason).toBe('runner_lost');
  });

  it('rejects reports from a superseded attempt after a lease re-claim', async () => {
    const runner = await registerRunner(1_000);
    const { run } = await createTask(runner.id, 2_000);
    const first = await store.claimNextRun({
      projectId,
      runnerId: runner.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(first?.attempts).toBe(1);
    const second = await store.claimNextRun({
      projectId,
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
      projectId,
      deviceId: 'device-1',
      deviceName: 'macbook',
      agent: 'codex',
      agentVersion: '1.0.0',
      capabilities: { models: [] },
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
      projectId,
      runnerId: runnerOne.id,
      now: 3_000,
      leaseMs: 60_000,
    });
    expect(claimedFirst?.task_id).toBe(first.task.id);
    expect(
      await store.claimNextRun({
        projectId,
        runnerId: runnerTwo.id,
        now: 3_100,
        leaseMs: 60_000,
      }),
    ).toBeNull();

    await store.completeRun(projectId, runnerOne.id, first.run.id, 1, { text: 'done' }, 4_000);
    const claimedSecond = await store.claimNextRun({
      projectId,
      runnerId: runnerTwo.id,
      now: 4_100,
      leaseMs: 60_000,
    });
    expect(claimedSecond?.task_id).toBe(second.task.id);
  });

  it('lists latest runs and filters tasks by stage group', async () => {
    const runner = await registerRunner(1_000);
    const first = await createTask(runner.id, 2_000);
    const second = await createTask(runner.id, 2_500);
    await store.claimNextRun({ projectId, runnerId: runner.id, now: 3_000, leaseMs: 60_000 });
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
