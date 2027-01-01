import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { inboxItemForTask } from '@provon/inbox/inbox';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { DrizzleTaskStore } from '@provon/meta-store/tasks/task-store';
import { prepareNormalizedTelemetrySpanForWrite } from '@provon/observability/telemetry-span-write';
import { AGENT_TASK_STAGES } from '@provon/tasks/tasks';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { TEST_ACCOUNT_ID } from './seed-data.js';
import { seedTasks } from './tasks.js';

describe('seedTasks', () => {
  it('seeds tasks across every stage with runs, questions, and comments', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-tasks-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_tasks';
    const projectId = 'pro_demo_tasks';
    const anchorMs = Date.UTC(2026, 11, 28, 12, 0, 0);

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);

      const seeded = await seedTasks(db, organizationId, projectId, anchorMs);
      const { result } = seeded;

      const storedMessages = await db.select().from(metaSchema.agentTaskMessages);
      expect(result).toMatchObject({
        runners: 2,
        tasks: 9,
        runs: 10,
        messages: storedMessages.length,
        comments: 3,
        questions: 1,
      });
      expect(storedMessages.length).toBeGreaterThan(0);

      const store = new DrizzleTaskStore(db);
      const tasks = await store.listTasks(projectId, { limit: 100 });
      expect(tasks).toHaveLength(9);
      expect(new Set(tasks.map((task) => task.stage))).toEqual(new Set(AGENT_TASK_STAGES));
      expect(tasks.every((task) => task.created_by_id === TEST_ACCOUNT_ID)).toBe(true);

      const latestRuns = await store.listLatestRuns(
        projectId,
        tasks.map((task) => task.id),
      );
      const latestRunByTask = new Map(latestRuns.map((run) => [run.task_id, run]));
      expect(latestRuns).toHaveLength(9);

      const pushTask = tasks.find((task) => task.prompt.includes('session refresh test'));
      expect(pushTask?.stage).toBe('needs_input');
      const pushRun = latestRunByTask.get(pushTask!.id);
      expect(pushRun).toMatchObject({
        status: 'failed',
        failure_reason: 'git_push_authentication',
        runner_id: expect.stringMatching(/^atrt/),
      });
      expect(
        inboxItemForTask(
          {
            stage: pushTask!.stage,
            updated_at: pushTask!.updated_at,
            latest_run: pushRun ?? null,
            open_question: null,
          },
          null,
        ),
      ).toMatchObject({
        kind: 'unblock',
        progress: expect.arrayContaining([{ label: 'commit', value: '4b7c1e2a9f3d' }]),
        continuesContext: true,
      });

      const openQuestions = await store.listOpenQuestions(
        projectId,
        tasks.map((task) => task.id),
      );
      expect(openQuestions).toHaveLength(1);
      expect(openQuestions[0]?.text).toContain('/settings/profile');
      expect(tasks.find((task) => task.id === openQuestions[0]?.task_id)?.stage).toBe(
        'needs_input',
      );

      const checkoutTask = tasks.find((task) => task.prompt.includes('checkout total rounding'));
      expect(checkoutTask?.stage).toBe('review');
      const checkoutRuns = await store.listRuns(projectId, checkoutTask!.id);
      expect(checkoutRuns.map((run) => run.status)).toEqual(['completed', 'completed']);
      const firstCheckoutRun = checkoutRuns[0]!;
      const latestCheckoutRun = checkoutRuns[1]!;
      const checkoutAgentSessionId = firstCheckoutRun.agent_session_id;
      expect(checkoutAgentSessionId).toMatch(/^atsn/);
      expect(firstCheckoutRun).toMatchObject({
        task_id: checkoutTask!.id,
        agent_session_id: checkoutAgentSessionId,
        resume_agent_session_id: null,
      });
      expect(latestCheckoutRun).toMatchObject({
        task_id: checkoutTask!.id,
        agent_session_id: checkoutAgentSessionId,
        resume_agent_session_id: checkoutAgentSessionId,
      });
      expect(latestCheckoutRun.prompt).toContain('Requested changes:');
      expect(latestCheckoutRun.result?.['changes']).toMatchObject({ total: 2 });
      for (const run of checkoutRuns) {
        const messages = await store.listMessages(projectId, run.id);
        expect(messages.map((message) => message.seq)).toEqual(
          messages.map((_, index) => index + 1),
        );
        expect(messages[0]).toMatchObject({
          kind: 'session',
          payload: { cwd: '/workspace/acme-web', agent_session_id: checkoutAgentSessionId },
        });
        expect(run.result?.['agent_session_id']).toBe(checkoutAgentSessionId);
      }

      const checkoutSpans = seeded.spans.filter(
        (span) => span.conversation_id === `claude-code:${checkoutAgentSessionId}`,
      );
      expect(checkoutSpans.length).toBeGreaterThan(0);
      expect(checkoutSpans.some((span) => span.gen_ai?.operation_name === 'chat')).toBe(true);
      expect(new Set(checkoutSpans.map((span) => span.trace_id))).toEqual(
        new Set(checkoutRuns.map((run) => `provon-demo-task-trace-${run.id}`)),
      );
      expect(new Set(checkoutSpans.map((span) => span.attributes['provon.task.id']))).toEqual(
        new Set([checkoutTask!.id]),
      );
      expect(new Set(checkoutSpans.map((span) => span.attributes['provon.task.run.id']))).toEqual(
        new Set(checkoutRuns.map((run) => run.id)),
      );

      const allRuns = (
        await Promise.all(tasks.map((task) => store.listRuns(projectId, task.id)))
      ).flat();
      const runsWithAgentSession = allRuns.filter((run) => run.agent_session_id !== null);
      expect(runsWithAgentSession).toHaveLength(8);
      for (const run of runsWithAgentSession) {
        const sessionMessage = (await store.listMessages(projectId, run.id)).find(
          (message) => message.kind === 'session',
        );
        expect(sessionMessage).toMatchObject({
          payload: { agent_session_id: run.agent_session_id },
        });
        if (run.status !== 'running') {
          expect(run.result?.['agent_session_id']).toBe(run.agent_session_id);
        }
      }
      expect(new Set(seeded.spans.map((span) => span.attributes['provon.task.run.id']))).toEqual(
        new Set(runsWithAgentSession.map((run) => run.id)),
      );
      for (const span of seeded.spans) {
        const run = allRuns.find(
          (candidate) => candidate.id === span.attributes['provon.task.run.id'],
        );
        expect(run).toBeDefined();
        expect(span.attributes['provon.task.id']).toBe(run!.task_id);
        expect(span.conversation_id).toBe(span.attributes['gen_ai.conversation.id']);
      }
      expect(seeded.spans.some((span) => span.conversation_id?.startsWith('codex:atsn'))).toBe(
        true,
      );
      expect(pushRun?.agent_session_id).toMatch(/^atsn/);
      expect(
        seeded.spans.some(
          (span) => span.conversation_id === `claude-code:${pushRun!.agent_session_id}`,
        ),
      ).toBe(true);
      for (const span of seeded.spans) {
        expect(() => prepareNormalizedTelemetrySpanForWrite(span)).not.toThrow();
      }

      const runners = await store.listRunners(organizationId);
      expect(runners).toHaveLength(2);
      expect(runners.find((runner) => runner.agent === 'codex')?.status).toBe('offline');
      expect(runners.find((runner) => runner.agent === 'claude-code')?.capabilities).toMatchObject({
        session_resume: true,
      });
      expect(
        runners.find((runner) => runner.agent === 'codex')?.capabilities.session_resume,
      ).toBeUndefined();
      expect(
        (await store.listTaskSourceFolders(projectId)).map((binding) => binding.device_id),
      ).toEqual(['demo-build-studio', 'demo-macbook-web']);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
