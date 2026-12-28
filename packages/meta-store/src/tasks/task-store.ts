import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  lte,
  ne,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  AGENT_TASK_MAX_ATTEMPTS,
  AGENT_TASK_MAX_MESSAGES,
  AGENT_TASK_REDELIVERY_GRACE_MS,
  DEFAULT_TASK_RUNNER_MAX_CONCURRENT_TASKS,
  applyAgentTaskAccepted,
  applyAgentTaskCanceled,
  applyAgentTaskEnqueued,
  applyAgentTaskQuestionAsked,
  applyAgentTaskRunCancelAck,
  applyAgentTaskRunCancelRequest,
  applyAgentTaskRunClaim,
  applyAgentTaskRunComplete,
  applyAgentTaskRunFailure,
  applyAgentTaskRunStart,
  isAgentTaskActiveRunStatus,
  isAgentTaskClosed,
  isAgentTaskTerminalRunStatus,
  isTaskRunnerOnline,
  reclaimExpiredAgentTaskRun,
  type AcceptAgentTaskInput,
  type AddAgentTaskCommentInput,
  type AgentTask,
  type AgentTaskComment,
  type AgentTaskMessage,
  type AgentTaskQuestion,
  type AgentTaskRun,
  type AgentTaskRunClaim,
  type AgentTaskRunStatus,
  type AgentTaskStage,
  type AgentTaskStore,
  type AnswerAgentTaskQuestionInput,
  type AppendAgentTaskMessageInput,
  type AskAgentTaskQuestionInput,
  type ClaimNextAgentTaskRunInput,
  type CreateAgentTaskInput,
  type CreateTaskWatchInput,
  type EnqueueAgentTaskRunInput,
  type ListPullRequestWatchesInput,
  type RegisterTaskRunnerInput,
  type TaskRunner,
  type TaskRunnerHeartbeatResult,
  type TaskSourceFolder,
  type TaskSourceFolders,
  type UpdateAgentTaskQuestionAnswerInput,
} from '@provon/tasks/tasks';
import type {
  TaskWatch,
  TaskWatchEventRecord,
  TaskWatchEventRecordInput,
} from '@provon/tasks/task-watch';
import {
  createAgentTaskCommentId,
  createAgentTaskId,
  createAgentTaskMessageId,
  createAgentTaskQuestionId,
  createAgentTaskRunId,
  createAgentTaskWatchEventId,
  createAgentTaskWatchId,
  createTaskRunnerId,
} from '@provon/tasks/task-ids';
import type { TasksDb } from '../db/scopes.js';
import {
  taskRunners,
  agentTasks,
  agentTaskRuns,
  agentTaskMessages,
  agentTaskComments,
  agentTaskQuestions,
  agentTaskWatches,
  agentTaskWatchEvents,
  projectTaskSourceFolders,
} from '../schema/tasks.js';

type TaskRunnerRow = typeof taskRunners.$inferSelect;
type AgentTaskRow = typeof agentTasks.$inferSelect;
type AgentTaskRunRow = typeof agentTaskRuns.$inferSelect;
type AgentTaskMessageRow = typeof agentTaskMessages.$inferSelect;
type AgentTaskCommentRow = typeof agentTaskComments.$inferSelect;
type AgentTaskQuestionRow = typeof agentTaskQuestions.$inferSelect;
type AgentTaskWatchRow = typeof agentTaskWatches.$inferSelect;
type AgentTaskWatchEventRow = typeof agentTaskWatchEvents.$inferSelect;

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const DEFAULT_MESSAGE_LIMIT = 500;
const MAX_MESSAGE_LIMIT = 2_000;
const CLAIM_CANDIDATE_SCAN = 8;

/**
 * Drizzle-backed implementation of the agent task store.
 *
 * SQLite (libSQL / D1) serializes writers, so the claim path relies on a
 * conditional `UPDATE ... WHERE status = 'queued' ... RETURNING` rather than a
 * read-then-write transaction: a concurrent claimer that already moved the row
 * makes this update match zero rows and the caller moves on to the next
 * candidate.
 */
export class DrizzleTaskStore implements AgentTaskStore {
  constructor(private readonly db: TasksDb) {}

  async listTaskSourceFolders(projectId: string): Promise<TaskSourceFolders[]> {
    const rows = await this.db
      .select()
      .from(projectTaskSourceFolders)
      .where(eq(projectTaskSourceFolders.projectId, projectId))
      .orderBy(asc(projectTaskSourceFolders.deviceId))
      .all();
    return rows.map((row) => ({
      device_id: row.deviceId,
      folders: row.folders,
    }));
  }

  async setTaskSourceFolders(
    projectId: string,
    deviceId: string,
    folders: TaskSourceFolder[],
    now: number,
  ): Promise<TaskSourceFolders> {
    await this.db
      .insert(projectTaskSourceFolders)
      .values({ projectId, deviceId, folders, updatedAt: now })
      .onConflictDoUpdate({
        target: [projectTaskSourceFolders.projectId, projectTaskSourceFolders.deviceId],
        set: { folders, updatedAt: now },
      });
    return { device_id: deviceId, folders };
  }

  async registerRunner(input: RegisterTaskRunnerInput): Promise<TaskRunner> {
    const row = await this.db
      .insert(taskRunners)
      .values({
        projectId: input.projectId,
        id: createTaskRunnerId(),
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        agent: input.agent,
        agentVersion: input.agentVersion,
        status: 'online',
        capabilities: input.capabilities,
        maxConcurrentTasks: DEFAULT_TASK_RUNNER_MAX_CONCURRENT_TASKS,
        wakeSeq: 0,
        lastSeenAt: input.now,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [taskRunners.projectId, taskRunners.deviceId, taskRunners.agent],
        set: {
          deviceName: input.deviceName,
          agentVersion: input.agentVersion,
          status: 'online',
          capabilities: input.capabilities,
          lastSeenAt: input.now,
          updatedAt: input.now,
        },
      })
      .returning();
    return runnerFromRow(row[0]!);
  }

  async heartbeatRunner(
    projectId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerHeartbeatResult | null> {
    const rows = await this.db
      .update(taskRunners)
      .set({ status: 'online', lastSeenAt: now, updatedAt: now })
      .where(and(eq(taskRunners.projectId, projectId), eq(taskRunners.id, runnerId)))
      .returning();
    const runner = rows[0];
    if (!runner) return null;
    const cancelRows = await this.db
      .select({ id: agentTaskRuns.id })
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          eq(agentTaskRuns.runnerId, runnerId),
          isNotNull(agentTaskRuns.cancelRequestedAt),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .all();
    return {
      runner: runnerFromRow(runner),
      cancelRunIds: cancelRows.map((row) => row.id),
    };
  }

  async markRunnerOffline(projectId: string, runnerId: string, now: number): Promise<void> {
    await this.db
      .update(taskRunners)
      .set({ status: 'offline', updatedAt: now })
      .where(and(eq(taskRunners.projectId, projectId), eq(taskRunners.id, runnerId)));
  }

  async getRunner(projectId: string, runnerId: string): Promise<TaskRunner | null> {
    const row = await this.db
      .select()
      .from(taskRunners)
      .where(and(eq(taskRunners.projectId, projectId), eq(taskRunners.id, runnerId)))
      .limit(1)
      .get();
    return row ? runnerFromRow(row) : null;
  }

  async listRunners(projectId: string): Promise<TaskRunner[]> {
    const rows = await this.db
      .select()
      .from(taskRunners)
      .where(eq(taskRunners.projectId, projectId))
      .orderBy(asc(taskRunners.createdAt), asc(taskRunners.id))
      .all();
    return rows.map(runnerFromRow);
  }

  async createTask(input: CreateAgentTaskInput): Promise<{ task: AgentTask; run: AgentTaskRun }> {
    const task: AgentTask = {
      id: createAgentTaskId(),
      project_id: input.projectId,
      prompt: input.prompt,
      context_refs: input.contextRefs,
      source_folders: input.sourceFolders,
      stage: input.stage,
      wait_note: input.waitNote,
      created_by_type: input.createdByType,
      created_by_id: input.createdById,
      accepted_at: null,
      accepted_by_type: null,
      accepted_by_id: null,
      created_at: input.now,
      updated_at: input.now,
    };
    const run: AgentTaskRun = {
      id: createAgentTaskRunId(),
      project_id: input.projectId,
      task_id: task.id,
      runner_id: input.runnerId,
      agent: input.agent,
      model: input.model,
      reasoning_effort: input.reasoningEffort,
      prompt: input.prompt,
      resume_session_id: null,
      status: 'queued',
      attempts: 0,
      max_attempts: AGENT_TASK_MAX_ATTEMPTS,
      lease_expires_at: null,
      cancel_requested_at: null,
      dispatched_at: null,
      started_at: null,
      completed_at: null,
      failure_reason: null,
      result: null,
      created_at: input.now,
      updated_at: input.now,
    };
    await this.db.insert(agentTasks).values(taskToRow(task));
    await this.db.insert(agentTaskRuns).values(runToRow(run));
    await this.bumpRunnerWake(input.projectId, input.runnerId, input.now);
    return { task, run };
  }

  async getTask(projectId: string, taskId: string): Promise<AgentTask | null> {
    const row = await this.db
      .select()
      .from(agentTasks)
      .where(and(eq(agentTasks.projectId, projectId), eq(agentTasks.id, taskId)))
      .limit(1)
      .get();
    return row ? taskFromRow(row) : null;
  }

  async listTasks(
    projectId: string,
    options: { stages?: readonly AgentTaskStage[]; createdByUserId?: string; limit?: number } = {},
  ): Promise<AgentTask[]> {
    const limit = clampLimit(options.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    const conditions = [eq(agentTasks.projectId, projectId)];
    if (options.stages && options.stages.length > 0) {
      conditions.push(inArray(agentTasks.stage, [...options.stages]));
    }
    if (options.createdByUserId) {
      conditions.push(
        eq(agentTasks.createdByType, 'user'),
        eq(agentTasks.createdById, options.createdByUserId),
      );
    }
    const rows = await this.db
      .select()
      .from(agentTasks)
      .where(and(...conditions))
      .orderBy(desc(agentTasks.updatedAt), desc(agentTasks.id))
      .limit(limit)
      .all();
    return rows.map(taskFromRow);
  }

  async listLatestRuns(projectId: string, taskIds: readonly string[]): Promise<AgentTaskRun[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(agentTaskRuns)
      .where(
        and(eq(agentTaskRuns.projectId, projectId), inArray(agentTaskRuns.taskId, [...taskIds])),
      )
      .orderBy(desc(agentTaskRuns.createdAt), desc(agentTaskRuns.id))
      .all();
    const seen = new Set<string>();
    const latest: AgentTaskRun[] = [];
    for (const row of rows) {
      if (seen.has(row.taskId)) continue;
      seen.add(row.taskId);
      latest.push(runFromRow(row));
    }
    return latest;
  }

  async listOpenQuestions(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AgentTaskQuestion[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(agentTaskQuestions)
      .where(
        and(
          eq(agentTaskQuestions.projectId, projectId),
          inArray(agentTaskQuestions.taskId, [...taskIds]),
          eq(agentTaskQuestions.status, 'open'),
        ),
      )
      .orderBy(desc(agentTaskQuestions.askedAt), desc(agentTaskQuestions.id))
      .all();
    const seen = new Set<string>();
    const open: AgentTaskQuestion[] = [];
    for (const row of rows) {
      if (seen.has(row.taskId)) continue;
      seen.add(row.taskId);
      open.push(questionFromRow(row));
    }
    return open;
  }

  async listRuns(projectId: string, taskId: string): Promise<AgentTaskRun[]> {
    const rows = await this.db
      .select()
      .from(agentTaskRuns)
      .where(and(eq(agentTaskRuns.projectId, projectId), eq(agentTaskRuns.taskId, taskId)))
      .orderBy(asc(agentTaskRuns.createdAt), asc(agentTaskRuns.id))
      .all();
    return rows.map(runFromRow);
  }

  async listComments(projectId: string, taskId: string): Promise<AgentTaskComment[]> {
    const rows = await this.db
      .select()
      .from(agentTaskComments)
      .where(and(eq(agentTaskComments.projectId, projectId), eq(agentTaskComments.taskId, taskId)))
      .orderBy(asc(agentTaskComments.createdAt), asc(agentTaskComments.id))
      .all();
    return rows.map(commentFromRow);
  }

  async listQuestions(projectId: string, taskId: string): Promise<AgentTaskQuestion[]> {
    const rows = await this.db
      .select()
      .from(agentTaskQuestions)
      .where(
        and(eq(agentTaskQuestions.projectId, projectId), eq(agentTaskQuestions.taskId, taskId)),
      )
      .orderBy(asc(agentTaskQuestions.askedAt), asc(agentTaskQuestions.id))
      .all();
    return rows.map(questionFromRow);
  }

  async addComment(input: AddAgentTaskCommentInput): Promise<AgentTaskComment | null> {
    const task = await this.getTask(input.projectId, input.taskId);
    if (!task) return null;
    const comment: AgentTaskComment = {
      id: createAgentTaskCommentId(),
      task_id: input.taskId,
      kind: input.kind,
      author_type: input.authorType,
      author_id: input.authorId,
      body: input.body,
      created_at: input.now,
    };
    await this.db.insert(agentTaskComments).values(commentToRow(input.projectId, comment));
    await this.touchTask(input.projectId, input.taskId, input.now);
    return comment;
  }

  async acceptTask(
    input: AcceptAgentTaskInput,
  ): Promise<{ task: AgentTask; comment: AgentTaskComment | null } | null> {
    const existing = await this.getTask(input.projectId, input.taskId);
    if (!existing) return null;
    const next = applyAgentTaskAccepted(existing, input.actorType, input.actorId, input.now);
    if (!next) return null;
    const updated = await this.db
      .update(agentTasks)
      .set(taskWorkColumns(next))
      .where(
        and(
          eq(agentTasks.projectId, input.projectId),
          eq(agentTasks.id, input.taskId),
          eq(agentTasks.stage, 'review'),
        ),
      )
      .returning();
    if (!updated[0]) return null;
    let comment: AgentTaskComment | null = null;
    if (input.comment) {
      comment = {
        id: createAgentTaskCommentId(),
        task_id: input.taskId,
        kind: 'comment',
        author_type: input.actorType,
        author_id: input.actorId,
        body: input.comment,
        created_at: input.now,
      };
      await this.db.insert(agentTaskComments).values(commentToRow(input.projectId, comment));
    }
    return { task: taskFromRow(updated[0]), comment };
  }

  async enqueueRun(
    input: EnqueueAgentTaskRunInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment | null } | null> {
    const existing = await this.getTask(input.projectId, input.taskId);
    if (!existing || existing.stage !== input.expectedStage) return null;
    const next = applyAgentTaskEnqueued(existing, {
      waitNote: input.waitNote,
      now: input.now,
    });
    const updated = await this.db
      .update(agentTasks)
      .set(taskWorkColumns(next))
      .where(
        and(
          eq(agentTasks.projectId, input.projectId),
          eq(agentTasks.id, input.taskId),
          eq(agentTasks.stage, input.expectedStage),
        ),
      )
      .returning();
    if (!updated[0]) return null;
    let comment: AgentTaskComment | null = null;
    if (input.comment) {
      comment = {
        id: createAgentTaskCommentId(),
        task_id: input.taskId,
        kind: input.comment.kind,
        author_type: input.comment.authorType,
        author_id: input.comment.authorId,
        body: input.comment.body,
        created_at: input.now,
      };
      await this.db.insert(agentTaskComments).values(commentToRow(input.projectId, comment));
    }
    const run: AgentTaskRun = {
      id: createAgentTaskRunId(),
      project_id: input.projectId,
      task_id: input.taskId,
      runner_id: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoning_effort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resume_session_id: input.run.resumeSessionId,
      status: 'queued',
      attempts: 0,
      max_attempts: AGENT_TASK_MAX_ATTEMPTS,
      lease_expires_at: null,
      cancel_requested_at: null,
      dispatched_at: null,
      started_at: null,
      completed_at: null,
      failure_reason: null,
      result: null,
      created_at: input.now,
      updated_at: input.now,
    };
    await this.db.insert(agentTaskRuns).values(runToRow(run));
    await this.bumpRunnerWake(input.projectId, input.run.runnerId, input.now);
    return { task: taskFromRow(updated[0]), run, comment };
  }

  async answerQuestion(
    input: AnswerAgentTaskQuestionInput,
  ): Promise<{ task: AgentTask; question: AgentTaskQuestion; run: AgentTaskRun } | null> {
    const existing = await this.getTask(input.projectId, input.taskId);
    if (!existing || existing.stage !== 'needs_you') return null;
    const next = applyAgentTaskEnqueued(existing, {
      waitNote: input.waitNote,
      now: input.now,
    });
    const run: AgentTaskRun = {
      id: createAgentTaskRunId(),
      project_id: input.projectId,
      task_id: input.taskId,
      runner_id: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoning_effort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resume_session_id: input.run.resumeSessionId,
      status: 'queued',
      attempts: 0,
      max_attempts: AGENT_TASK_MAX_ATTEMPTS,
      lease_expires_at: null,
      cancel_requested_at: null,
      dispatched_at: null,
      started_at: null,
      completed_at: null,
      failure_reason: null,
      result: null,
      created_at: input.now,
      updated_at: input.now,
    };
    // One atomic transition: the task update is the gate (the task still waits
    // in needs_you on this open question), and every later statement applies
    // only when the previous one changed a row (`changes()`), so the answer,
    // the task stage, the follow-up run and the runner wake commit together or
    // not at all.
    const [updatedTasks, answeredQuestions] = await this.db.batch([
      this.db
        .update(agentTasks)
        .set(taskWorkColumns(next))
        .where(
          and(
            eq(agentTasks.projectId, input.projectId),
            eq(agentTasks.id, input.taskId),
            eq(agentTasks.stage, 'needs_you'),
            sql`exists (select 1 from ${agentTaskQuestions} where ${agentTaskQuestions.projectId} = ${input.projectId} and ${agentTaskQuestions.taskId} = ${input.taskId} and ${agentTaskQuestions.id} = ${input.questionId} and ${agentTaskQuestions.status} = 'open')`,
          ),
        )
        .returning(),
      this.db
        .update(agentTaskQuestions)
        .set({
          status: 'answered',
          answer: input.answer,
          answeredByType: input.answeredByType,
          answeredById: input.answeredById,
          answeredAt: input.now,
        })
        .where(
          and(
            eq(agentTaskQuestions.projectId, input.projectId),
            eq(agentTaskQuestions.taskId, input.taskId),
            eq(agentTaskQuestions.id, input.questionId),
            eq(agentTaskQuestions.status, 'open'),
            sql`changes() = 1`,
          ),
        )
        .returning(),
      this.db.insert(agentTaskRuns).select((query) =>
        query
          .select({
            projectId: sql`${run.project_id}`.as('project_id'),
            id: sql`${run.id}`.as('id'),
            taskId: sql`${run.task_id}`.as('task_id'),
            runnerId: sql`${run.runner_id}`.as('runner_id'),
            agent: sql`${run.agent}`.as('agent'),
            model: nullableSql(run.model).as('model'),
            reasoningEffort: nullableSql(run.reasoning_effort).as('reasoning_effort'),
            prompt: sql`${run.prompt}`.as('prompt'),
            resumeSessionId: nullableSql(run.resume_session_id).as('resume_session_id'),
            status: sql`${run.status}`.as('status'),
            attempts: sql`${run.attempts}`.as('attempts'),
            maxAttempts: sql`${run.max_attempts}`.as('max_attempts'),
            leaseExpiresAt: nullableSql(run.lease_expires_at).as('lease_expires_at'),
            cancelRequestedAt: nullableSql(run.cancel_requested_at).as('cancel_requested_at'),
            dispatchedAt: nullableSql(run.dispatched_at).as('dispatched_at'),
            startedAt: nullableSql(run.started_at).as('started_at'),
            completedAt: nullableSql(run.completed_at).as('completed_at'),
            failureReason: nullableSql(run.failure_reason).as('failure_reason'),
            result: sql`null`.as('result'),
            createdAt: sql`${run.created_at}`.as('created_at'),
            updatedAt: sql`${run.updated_at}`.as('updated_at'),
          })
          .from(agentTasks)
          .where(
            and(
              eq(agentTasks.projectId, input.projectId),
              eq(agentTasks.id, input.taskId),
              sql`changes() = 1`,
            ),
          ),
      ),
      this.db
        .update(taskRunners)
        .set({ wakeSeq: sql`${taskRunners.wakeSeq} + 1`, updatedAt: input.now })
        .where(
          and(
            eq(taskRunners.projectId, input.projectId),
            eq(taskRunners.id, input.run.runnerId),
            sql`changes() = 1`,
          ),
        ),
    ]);
    const task = updatedTasks[0];
    const question = answeredQuestions[0];
    if (!task || !question) return null;
    return { task: taskFromRow(task), question: questionFromRow(question), run };
  }

  async updateQuestionAnswer(
    input: UpdateAgentTaskQuestionAnswerInput,
  ): Promise<AgentTaskQuestion | null> {
    const updated = await this.db
      .update(agentTaskQuestions)
      .set({
        status: 'answered',
        answer: input.answer,
        answeredByType: input.answeredByType,
        answeredById: input.answeredById,
        answeredAt: input.answeredAt,
      })
      .where(
        and(
          eq(agentTaskQuestions.projectId, input.projectId),
          eq(agentTaskQuestions.taskId, input.taskId),
          eq(agentTaskQuestions.id, input.questionId),
          ne(agentTaskQuestions.status, 'withdrawn'),
        ),
      )
      .returning();
    return updated[0] ? questionFromRow(updated[0]) : null;
  }

  async claimNextRun(input: ClaimNextAgentTaskRunInput): Promise<AgentTaskRunClaim | null> {
    const runner = await this.getRunner(input.projectId, input.runnerId);
    if (!runner) return null;
    await this.reclaimExpiredLeases(input.projectId, input.runnerId, input.now);
    if (input.heldRunIds !== undefined) {
      await this.redeliverUnheldRuns(input.projectId, input.runnerId, input.heldRunIds, input.now);
    }
    if (!isTaskRunnerOnline(runner, input.now)) return null;
    const activeRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.projectId, input.projectId),
          eq(agentTaskRuns.runnerId, input.runnerId),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .get();
    const active = Number(activeRow?.count ?? 0);
    if (active >= runner.max_concurrent_tasks) return null;
    const candidates = await this.db
      .select({
        run: agentTaskRuns,
        contextRefs: agentTasks.contextRefs,
        sourceFolders: agentTasks.sourceFolders,
      })
      .from(agentTaskRuns)
      .innerJoin(
        agentTasks,
        and(
          eq(agentTasks.projectId, agentTaskRuns.projectId),
          eq(agentTasks.id, agentTaskRuns.taskId),
        ),
      )
      .where(
        and(
          eq(agentTaskRuns.projectId, input.projectId),
          eq(agentTaskRuns.runnerId, input.runnerId),
          eq(agentTaskRuns.status, 'queued'),
          notInArray(agentTasks.stage, ['accepted', 'canceled']),
        ),
      )
      .orderBy(asc(agentTaskRuns.createdAt), asc(agentTaskRuns.id))
      .limit(CLAIM_CANDIDATE_SCAN)
      .all();
    for (const candidate of candidates) {
      const next = applyAgentTaskRunClaim(runFromRow(candidate.run), input.now, input.leaseMs);
      const updated = await this.db
        .update(agentTaskRuns)
        .set(runStatusColumns(next))
        .where(
          and(
            eq(agentTaskRuns.projectId, input.projectId),
            eq(agentTaskRuns.id, next.id),
            eq(agentTaskRuns.status, 'queued'),
          ),
        )
        .returning();
      if (!updated[0]) continue;
      await this.moveTaskStage(next.task_id, input.projectId, 'working', input.now);
      return {
        ...runFromRow(updated[0]),
        context_refs: candidate.contextRefs,
        source_folders: candidate.sourceFolders,
      };
    }
    return null;
  }

  async markRunRunning(
    projectId: string,
    runnerId: string,
    runId: string,
    now: number,
  ): Promise<AgentTaskRun | null> {
    const existing = await this.getRun(projectId, runId);
    if (!existing || existing.runner_id !== runnerId) return null;
    if (existing.status === 'running') return existing;
    if (existing.status !== 'dispatched') return null;
    const next = applyAgentTaskRunStart(existing, now);
    const updated = await this.db
      .update(agentTaskRuns)
      .set(runStatusColumns(next))
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          eq(agentTaskRuns.id, runId),
          eq(agentTaskRuns.runnerId, runnerId),
          eq(agentTaskRuns.status, 'dispatched'),
        ),
      )
      .returning();
    if (!updated[0]) return null;
    await this.moveTaskStage(next.task_id, projectId, 'working', now);
    return runFromRow(updated[0]);
  }

  async appendMessages(
    projectId: string,
    runnerId: string,
    runId: string,
    messages: readonly AppendAgentTaskMessageInput[],
  ): Promise<number> {
    if (messages.length === 0) return 0;
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId) return 0;
    if (run.status !== 'dispatched' && run.status !== 'running') return 0;
    const countRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentTaskMessages)
      .where(and(eq(agentTaskMessages.projectId, projectId), eq(agentTaskMessages.runId, runId)))
      .get();
    const existing = Number(countRow?.count ?? 0);
    const room = Math.max(0, AGENT_TASK_MAX_MESSAGES - existing);
    if (room === 0) return 0;
    const rows = messages.slice(0, room).map((message) => ({
      projectId,
      id: createAgentTaskMessageId(),
      taskId: run.task_id,
      runId,
      seq: message.seq,
      kind: message.kind,
      payload: message.payload,
      createdAt: message.now,
    }));
    const inserted = await this.db
      .insert(agentTaskMessages)
      .values(rows)
      .onConflictDoNothing()
      .returning({ id: agentTaskMessages.id });
    return inserted.length;
  }

  async listMessages(
    projectId: string,
    runId: string,
    options: { afterSeq?: number; limit?: number } = {},
  ): Promise<AgentTaskMessage[]> {
    const limit = clampLimit(options.limit, DEFAULT_MESSAGE_LIMIT, MAX_MESSAGE_LIMIT);
    const afterSeq = options.afterSeq ?? 0;
    const rows = await this.db
      .select()
      .from(agentTaskMessages)
      .where(
        and(
          eq(agentTaskMessages.projectId, projectId),
          eq(agentTaskMessages.runId, runId),
          gt(agentTaskMessages.seq, afterSeq),
        ),
      )
      .orderBy(asc(agentTaskMessages.seq))
      .limit(limit)
      .all();
    return rows.map(messageFromRow);
  }

  async completeRun(
    projectId: string,
    runnerId: string,
    runId: string,
    result: Record<string, unknown>,
    now: number,
  ): Promise<AgentTaskRun | null> {
    return this.settleActiveRun(projectId, runnerId, runId, {
      run: (run) => applyAgentTaskRunComplete(run, now, result),
      taskStage: 'review',
      now,
    });
  }

  async failRun(
    projectId: string,
    runnerId: string,
    runId: string,
    failureReason: string,
    errorMessage: string,
    now: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun | null> {
    return this.settleActiveRun(projectId, runnerId, runId, {
      run: (run) => applyAgentTaskRunFailure(run, now, failureReason, errorMessage, checkpoint),
      taskStage: 'needs_you',
      now,
    });
  }

  async askRunQuestion(
    input: AskAgentTaskQuestionInput,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTask } | null> {
    const existing = await this.getRun(input.projectId, input.runId);
    if (!existing || existing.runner_id !== input.runnerId) return null;
    if (!isAgentTaskActiveRunStatus(existing.status)) return null;
    if (existing.cancel_requested_at !== null) {
      // The team asked to cancel: settle as canceled instead of parking the
      // task on a question nobody is waiting to answer.
      await this.settleActiveRun(input.projectId, input.runnerId, input.runId, {
        run: (run) => applyAgentTaskRunCancelAck(run, input.now),
        taskStage: 'canceled',
        now: input.now,
      });
      return null;
    }
    const task = await this.getTask(input.projectId, existing.task_id);
    if (!task || isAgentTaskClosed(task.stage)) return null;
    const nextRun = applyAgentTaskRunComplete(existing, input.now, input.result);
    const updatedRun = await this.db
      .update(agentTaskRuns)
      .set(runStatusColumns(nextRun))
      .where(
        and(
          eq(agentTaskRuns.projectId, input.projectId),
          eq(agentTaskRuns.id, input.runId),
          eq(agentTaskRuns.runnerId, input.runnerId),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .returning();
    if (!updatedRun[0]) return null;
    await this.db
      .update(agentTaskQuestions)
      .set({ status: 'withdrawn' })
      .where(
        and(
          eq(agentTaskQuestions.projectId, input.projectId),
          eq(agentTaskQuestions.taskId, existing.task_id),
          eq(agentTaskQuestions.status, 'open'),
        ),
      );
    const question: AgentTaskQuestion = {
      id: createAgentTaskQuestionId(),
      task_id: existing.task_id,
      run_id: input.runId,
      text: input.text,
      status: 'open',
      asked_by_type: 'runner',
      asked_by_id: input.runnerId,
      asked_at: input.now,
      answer: null,
      answered_by_type: null,
      answered_by_id: null,
      answered_at: null,
    };
    await this.db.insert(agentTaskQuestions).values(questionToRow(input.projectId, question));
    const nextTask = applyAgentTaskQuestionAsked(task, input.now);
    await this.writeTask(input.projectId, nextTask);
    return { run: runFromRow(updatedRun[0]), question, task: nextTask };
  }

  async cancelRunAck(
    projectId: string,
    runnerId: string,
    runId: string,
    now: number,
  ): Promise<AgentTaskRun | null> {
    return this.settleActiveRun(projectId, runnerId, runId, {
      run: (run) => applyAgentTaskRunCancelAck(run, now),
      taskStage: 'canceled',
      now,
    });
  }

  async requestTaskCancel(
    projectId: string,
    taskId: string,
    now: number,
  ): Promise<{ task: AgentTask; run: AgentTaskRun | null } | null> {
    const existing = await this.getTask(projectId, taskId);
    if (!existing) return null;
    if (isAgentTaskClosed(existing.stage)) return { task: existing, run: null };
    const runs = await this.db
      .select()
      .from(agentTaskRuns)
      .where(and(eq(agentTaskRuns.projectId, projectId), eq(agentTaskRuns.taskId, taskId)))
      .orderBy(desc(agentTaskRuns.createdAt), desc(agentTaskRuns.id))
      .all();
    const active = runs.find((row) => isAgentTaskActiveRunStatus(row.status));
    if (active) {
      const nextRun = applyAgentTaskRunCancelRequest(runFromRow(active), now);
      if (nextRun !== runFromRow(active)) {
        const updated = await this.db
          .update(agentTaskRuns)
          .set(runStatusColumns(nextRun))
          .where(
            and(
              eq(agentTaskRuns.projectId, projectId),
              eq(agentTaskRuns.id, active.id),
              inArray(agentTaskRuns.status, ['dispatched', 'running']),
            ),
          )
          .returning();
        return {
          task: existing,
          run: updated[0] ? runFromRow(updated[0]) : runFromRow(active),
        };
      }
      return { task: existing, run: runFromRow(active) };
    }
    const queued = runs.find((row) => row.status === 'queued');
    let cancelledRun: AgentTaskRun | null = null;
    if (queued) {
      const nextRun = applyAgentTaskRunCancelRequest(runFromRow(queued), now);
      const updated = await this.db
        .update(agentTaskRuns)
        .set(runStatusColumns(nextRun))
        .where(
          and(
            eq(agentTaskRuns.projectId, projectId),
            eq(agentTaskRuns.id, queued.id),
            eq(agentTaskRuns.status, 'queued'),
          ),
        )
        .returning();
      cancelledRun = updated[0] ? runFromRow(updated[0]) : nextRun;
    }
    await this.withdrawOpenQuestions(projectId, taskId);
    const nextTask = applyAgentTaskCanceled(existing, now);
    const nextTaskColumns = taskWorkColumns(nextTask);
    const updatedTask = await this.db
      .update(agentTasks)
      .set(nextTaskColumns)
      .where(
        and(
          eq(agentTasks.projectId, projectId),
          eq(agentTasks.id, taskId),
          notInArray(agentTasks.stage, ['accepted', 'canceled']),
        ),
      )
      .returning();
    return { task: updatedTask[0] ? taskFromRow(updatedTask[0]) : nextTask, run: cancelledRun };
  }

  async getRun(projectId: string, runId: string): Promise<AgentTaskRun | null> {
    const row = await this.db
      .select()
      .from(agentTaskRuns)
      .where(and(eq(agentTaskRuns.projectId, projectId), eq(agentTaskRuns.id, runId)))
      .limit(1)
      .get();
    return row ? runFromRow(row) : null;
  }

  async createTaskWatch(input: CreateTaskWatchInput): Promise<TaskWatch> {
    const existing = await this.db
      .select()
      .from(agentTaskWatches)
      .where(
        and(
          eq(agentTaskWatches.projectId, input.projectId),
          eq(agentTaskWatches.taskId, input.taskId),
          eq(agentTaskWatches.provider, input.provider),
          eq(agentTaskWatches.kind, input.kind),
          eq(agentTaskWatches.repo, input.repo),
          eq(agentTaskWatches.number, input.number),
        ),
      )
      .limit(1)
      .get();
    if (existing) return watchFromRow(existing);
    const watch: TaskWatch = {
      id: createAgentTaskWatchId(),
      project_id: input.projectId,
      task_id: input.taskId,
      provider: input.provider,
      kind: input.kind,
      repo: input.repo,
      number: input.number,
      status: 'watching',
      draft: null,
      head_sha: null,
      last_event_at: null,
      fix_cycles: 0,
      comment_wakes: 0,
      paused_reason: null,
      created_at: input.now,
      updated_at: input.now,
    };
    await this.db.insert(agentTaskWatches).values(watchToRow(watch));
    return watch;
  }

  async listTaskWatches(projectId: string, taskId: string): Promise<TaskWatch[]> {
    const rows = await this.db
      .select()
      .from(agentTaskWatches)
      .where(and(eq(agentTaskWatches.projectId, projectId), eq(agentTaskWatches.taskId, taskId)))
      .orderBy(asc(agentTaskWatches.createdAt), asc(agentTaskWatches.id))
      .all();
    return rows.map(watchFromRow);
  }

  async getTaskWatch(projectId: string, watchId: string): Promise<TaskWatch | null> {
    const row = await this.db
      .select()
      .from(agentTaskWatches)
      .where(and(eq(agentTaskWatches.projectId, projectId), eq(agentTaskWatches.id, watchId)))
      .limit(1)
      .get();
    return row ? watchFromRow(row) : null;
  }

  async listWatchesForPullRequest(
    projectId: string,
    input: ListPullRequestWatchesInput,
  ): Promise<TaskWatch[]> {
    const rows = await this.db
      .select()
      .from(agentTaskWatches)
      .where(
        and(
          eq(agentTaskWatches.projectId, projectId),
          eq(agentTaskWatches.provider, input.provider),
          eq(agentTaskWatches.kind, input.kind),
          eq(agentTaskWatches.repo, input.repo),
          eq(agentTaskWatches.number, input.number),
        ),
      )
      .orderBy(asc(agentTaskWatches.createdAt), asc(agentTaskWatches.id))
      .all();
    return rows.map(watchFromRow);
  }

  async saveTaskWatch(watch: TaskWatch): Promise<TaskWatch> {
    const rows = await this.db
      .update(agentTaskWatches)
      .set({
        status: watch.status,
        draft: watch.draft,
        headSha: watch.head_sha,
        lastEventAt: watch.last_event_at,
        fixCycles: watch.fix_cycles,
        commentWakes: watch.comment_wakes,
        pausedReason: watch.paused_reason,
        updatedAt: watch.updated_at,
      })
      .where(
        and(eq(agentTaskWatches.projectId, watch.project_id), eq(agentTaskWatches.id, watch.id)),
      )
      .returning();
    return rows[0] ? watchFromRow(rows[0]) : watch;
  }

  async recordTaskWatchEvent(input: TaskWatchEventRecordInput): Promise<TaskWatchEventRecord> {
    const record: TaskWatchEventRecord = { id: createAgentTaskWatchEventId(), ...input };
    await this.db.insert(agentTaskWatchEvents).values(watchEventToRow(record));
    return record;
  }

  async listTaskWatchEvents(
    projectId: string,
    taskId: string,
    options: { limit?: number } = {},
  ): Promise<TaskWatchEventRecord[]> {
    const limit = clampLimit(options.limit, DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT);
    const rows = await this.db
      .select()
      .from(agentTaskWatchEvents)
      .where(
        and(eq(agentTaskWatchEvents.projectId, projectId), eq(agentTaskWatchEvents.taskId, taskId)),
      )
      .orderBy(desc(agentTaskWatchEvents.receivedAt), desc(agentTaskWatchEvents.id))
      .limit(limit)
      .all();
    return rows.map(watchEventFromRow);
  }

  private async bumpRunnerWake(projectId: string, runnerId: string, now: number): Promise<void> {
    await this.db
      .update(taskRunners)
      .set({ wakeSeq: sql`${taskRunners.wakeSeq} + 1`, updatedAt: now })
      .where(and(eq(taskRunners.projectId, projectId), eq(taskRunners.id, runnerId)));
  }

  private async touchTask(projectId: string, taskId: string, now: number): Promise<void> {
    await this.db
      .update(agentTasks)
      .set({ updatedAt: now })
      .where(and(eq(agentTasks.projectId, projectId), eq(agentTasks.id, taskId)));
  }

  private async writeTask(projectId: string, task: AgentTask): Promise<void> {
    await this.db
      .update(agentTasks)
      .set(taskWorkColumns(task))
      .where(
        and(
          eq(agentTasks.projectId, projectId),
          eq(agentTasks.id, task.id),
          notInArray(agentTasks.stage, ['accepted', 'canceled']),
        ),
      );
  }

  /** Move a task to a run-driven stage without reopening accepted or canceled tasks. */
  private async moveTaskStage(
    taskId: string,
    projectId: string,
    stage: AgentTaskStage,
    now: number,
  ): Promise<void> {
    await this.db
      .update(agentTasks)
      .set({ stage, waitNote: null, updatedAt: now })
      .where(
        and(
          eq(agentTasks.projectId, projectId),
          eq(agentTasks.id, taskId),
          notInArray(agentTasks.stage, ['accepted', 'canceled']),
        ),
      );
  }

  private async withdrawOpenQuestions(projectId: string, taskId: string): Promise<void> {
    await this.db
      .update(agentTaskQuestions)
      .set({ status: 'withdrawn' })
      .where(
        and(
          eq(agentTaskQuestions.projectId, projectId),
          eq(agentTaskQuestions.taskId, taskId),
          eq(agentTaskQuestions.status, 'open'),
        ),
      );
  }

  private async settleActiveRun(
    projectId: string,
    runnerId: string,
    runId: string,
    transition: {
      run: (run: AgentTaskRun) => AgentTaskRun;
      taskStage: AgentTaskStage;
      now: number;
    },
  ): Promise<AgentTaskRun | null> {
    const existing = await this.getRun(projectId, runId);
    if (!existing || existing.runner_id !== runnerId) return null;
    if (isAgentTaskTerminalRunStatus(existing.status)) return existing;
    if (!isAgentTaskActiveRunStatus(existing.status)) return null;
    // A pending cancel request wins over whatever the runner reports: the task
    // ends canceled instead of silently dropping the user's request.
    const cancelPending = existing.cancel_requested_at !== null;
    const next = cancelPending
      ? applyAgentTaskRunCancelAck(existing, transition.now)
      : transition.run(existing);
    const updated = await this.db
      .update(agentTaskRuns)
      .set(runStatusColumns(next))
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          eq(agentTaskRuns.id, runId),
          eq(agentTaskRuns.runnerId, runnerId),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .returning();
    if (!updated[0]) return null;
    await this.moveTaskStage(
      next.task_id,
      projectId,
      cancelPending ? 'canceled' : transition.taskStage,
      transition.now,
    );
    return runFromRow(updated[0]);
  }

  /**
   * A runner reports every run it still holds on each claim; dispatched rows
   * it does not hold (after the delivery grace window) lost their response and
   * go back on the queue for redelivery.
   */
  private async redeliverUnheldRuns(
    projectId: string,
    runnerId: string,
    heldRunIds: readonly string[],
    now: number,
  ): Promise<void> {
    const held = new Set(heldRunIds);
    const rows = await this.db
      .select()
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          eq(agentTaskRuns.runnerId, runnerId),
          eq(agentTaskRuns.status, 'dispatched'),
          lte(agentTaskRuns.dispatchedAt, now - AGENT_TASK_REDELIVERY_GRACE_MS),
        ),
      )
      .all();
    for (const row of rows) {
      if (held.has(row.id)) continue;
      await this.db
        .update(agentTaskRuns)
        .set({
          status: 'queued',
          leaseExpiresAt: null,
          dispatchedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(agentTaskRuns.projectId, projectId),
            eq(agentTaskRuns.id, row.id),
            eq(agentTaskRuns.status, 'dispatched'),
          ),
        );
    }
  }

  private async reclaimExpiredLeases(
    projectId: string,
    runnerId: string,
    now: number,
  ): Promise<void> {
    const stale = await this.db
      .select()
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          eq(agentTaskRuns.runnerId, runnerId),
          eq(agentTaskRuns.status, 'dispatched'),
          lte(agentTaskRuns.leaseExpiresAt, now),
        ),
      )
      .all();
    for (const row of stale) {
      const next = reclaimExpiredAgentTaskRun(runFromRow(row), now);
      if (!next) continue;
      const updated = await this.db
        .update(agentTaskRuns)
        .set(runStatusColumns(next))
        .where(
          and(
            eq(agentTaskRuns.projectId, projectId),
            eq(agentTaskRuns.id, next.id),
            eq(agentTaskRuns.status, 'dispatched'),
          ),
        )
        .returning();
      if (updated[0]?.status === 'failed') {
        await this.moveTaskStage(next.task_id, projectId, 'needs_you', now);
      }
    }
  }
}

/** Bind a nullable scalar in an insert-select list; drizzle omits `null`/`undefined` in sql templates. */
function nullableSql(value: string | number | null | undefined): SQL {
  return value === null || value === undefined ? sql`null` : sql`${value}`;
}

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(value)));
}

function runnerFromRow(row: TaskRunnerRow): TaskRunner {
  return {
    id: row.id,
    project_id: row.projectId,
    device_id: row.deviceId,
    device_name: row.deviceName,
    agent: row.agent,
    agent_version: row.agentVersion,
    status: row.status,
    capabilities: row.capabilities,
    max_concurrent_tasks: row.maxConcurrentTasks,
    wake_seq: row.wakeSeq,
    last_seen_at: row.lastSeenAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function taskFromRow(row: AgentTaskRow): AgentTask {
  return {
    id: row.id,
    project_id: row.projectId,
    prompt: row.prompt,
    context_refs: row.contextRefs,
    source_folders: row.sourceFolders,
    stage: row.stage,
    wait_note: row.waitNote,
    created_by_type: row.createdByType,
    created_by_id: row.createdById,
    accepted_at: row.acceptedAt,
    accepted_by_type: row.acceptedByType,
    accepted_by_id: row.acceptedById,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function runFromRow(row: AgentTaskRunRow): AgentTaskRun {
  return {
    id: row.id,
    project_id: row.projectId,
    task_id: row.taskId,
    runner_id: row.runnerId,
    agent: row.agent,
    model: row.model,
    reasoning_effort: row.reasoningEffort,
    prompt: row.prompt,
    resume_session_id: row.resumeSessionId,
    status: row.status,
    attempts: row.attempts,
    max_attempts: row.maxAttempts,
    lease_expires_at: row.leaseExpiresAt,
    cancel_requested_at: row.cancelRequestedAt,
    dispatched_at: row.dispatchedAt,
    started_at: row.startedAt,
    completed_at: row.completedAt,
    failure_reason: row.failureReason,
    result: row.result,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function messageFromRow(row: AgentTaskMessageRow): AgentTaskMessage {
  return {
    id: row.id,
    task_id: row.taskId,
    run_id: row.runId,
    seq: row.seq,
    kind: row.kind,
    payload: row.payload,
    created_at: row.createdAt,
  };
}

function commentFromRow(row: AgentTaskCommentRow): AgentTaskComment {
  return {
    id: row.id,
    task_id: row.taskId,
    kind: row.kind,
    author_type: row.authorType,
    author_id: row.authorId,
    body: row.body,
    created_at: row.createdAt,
  };
}

function questionFromRow(row: AgentTaskQuestionRow): AgentTaskQuestion {
  return {
    id: row.id,
    task_id: row.taskId,
    run_id: row.runId,
    text: row.text,
    status: row.status,
    asked_by_type: row.askedByType,
    asked_by_id: row.askedById,
    asked_at: row.askedAt,
    answer: row.answer,
    answered_by_type: row.answeredByType,
    answered_by_id: row.answeredById,
    answered_at: row.answeredAt,
  };
}

function taskToRow(task: AgentTask): typeof agentTasks.$inferInsert {
  return {
    projectId: task.project_id,
    id: task.id,
    prompt: task.prompt,
    contextRefs: task.context_refs,
    sourceFolders: task.source_folders,
    stage: task.stage,
    waitNote: task.wait_note,
    createdByType: task.created_by_type,
    createdById: task.created_by_id,
    acceptedAt: task.accepted_at,
    acceptedByType: task.accepted_by_type,
    acceptedById: task.accepted_by_id,
    createdAt: task.created_at,
    updatedAt: task.updated_at,
  };
}

function taskWorkColumns(task: AgentTask): Partial<typeof agentTasks.$inferInsert> {
  return {
    stage: task.stage,
    waitNote: task.wait_note,
    acceptedAt: task.accepted_at,
    acceptedByType: task.accepted_by_type,
    acceptedById: task.accepted_by_id,
    updatedAt: task.updated_at,
  };
}

function runToRow(run: AgentTaskRun): typeof agentTaskRuns.$inferInsert {
  return {
    projectId: run.project_id,
    id: run.id,
    taskId: run.task_id,
    runnerId: run.runner_id,
    agent: run.agent,
    model: run.model,
    reasoningEffort: run.reasoning_effort,
    prompt: run.prompt,
    resumeSessionId: run.resume_session_id,
    status: run.status,
    attempts: run.attempts,
    maxAttempts: run.max_attempts,
    leaseExpiresAt: run.lease_expires_at,
    cancelRequestedAt: run.cancel_requested_at,
    dispatchedAt: run.dispatched_at,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    failureReason: run.failure_reason,
    result: run.result,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
  };
}

function runStatusColumns(run: AgentTaskRun): Partial<typeof agentTaskRuns.$inferInsert> {
  return {
    status: run.status as AgentTaskRunStatus,
    attempts: run.attempts,
    leaseExpiresAt: run.lease_expires_at,
    cancelRequestedAt: run.cancel_requested_at,
    dispatchedAt: run.dispatched_at,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    failureReason: run.failure_reason,
    result: run.result,
    updatedAt: run.updated_at,
  };
}

function commentToRow(
  projectId: string,
  comment: AgentTaskComment,
): typeof agentTaskComments.$inferInsert {
  return {
    projectId,
    id: comment.id,
    taskId: comment.task_id,
    kind: comment.kind,
    authorType: comment.author_type,
    authorId: comment.author_id,
    body: comment.body,
    createdAt: comment.created_at,
  };
}

function questionToRow(
  projectId: string,
  question: AgentTaskQuestion,
): typeof agentTaskQuestions.$inferInsert {
  return {
    projectId,
    id: question.id,
    taskId: question.task_id,
    runId: question.run_id,
    text: question.text,
    status: question.status,
    askedByType: question.asked_by_type,
    askedById: question.asked_by_id,
    askedAt: question.asked_at,
    answer: question.answer,
    answeredByType: question.answered_by_type,
    answeredById: question.answered_by_id,
    answeredAt: question.answered_at,
  };
}

function watchFromRow(row: AgentTaskWatchRow): TaskWatch {
  return {
    id: row.id,
    project_id: row.projectId,
    task_id: row.taskId,
    provider: row.provider,
    kind: row.kind,
    repo: row.repo,
    number: row.number,
    status: row.status,
    draft: row.draft,
    head_sha: row.headSha,
    last_event_at: row.lastEventAt,
    fix_cycles: row.fixCycles,
    comment_wakes: row.commentWakes,
    paused_reason: row.pausedReason,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function watchToRow(watch: TaskWatch): typeof agentTaskWatches.$inferInsert {
  return {
    projectId: watch.project_id,
    id: watch.id,
    taskId: watch.task_id,
    provider: watch.provider,
    kind: watch.kind,
    repo: watch.repo,
    number: watch.number,
    status: watch.status,
    draft: watch.draft,
    headSha: watch.head_sha,
    lastEventAt: watch.last_event_at,
    fixCycles: watch.fix_cycles,
    commentWakes: watch.comment_wakes,
    pausedReason: watch.paused_reason,
    createdAt: watch.created_at,
    updatedAt: watch.updated_at,
  };
}

function watchEventFromRow(row: AgentTaskWatchEventRow): TaskWatchEventRecord {
  return {
    id: row.id,
    project_id: row.projectId,
    task_id: row.taskId,
    watch_id: row.watchId,
    provider: row.provider,
    kind: row.kind,
    repo: row.repo,
    number: row.number,
    action: row.action,
    head_sha: row.headSha,
    draft: row.draft,
    actor: row.actor,
    actor_kind: row.actorKind,
    detail: row.detail,
    occurred_at: row.occurredAt,
    received_at: row.receivedAt,
    decision: row.decision,
    reason: row.reason,
    run_id: row.runId,
  };
}

function watchEventToRow(record: TaskWatchEventRecord): typeof agentTaskWatchEvents.$inferInsert {
  return {
    projectId: record.project_id,
    id: record.id,
    taskId: record.task_id,
    watchId: record.watch_id,
    provider: record.provider,
    kind: record.kind,
    repo: record.repo,
    number: record.number,
    action: record.action,
    headSha: record.head_sha,
    draft: record.draft,
    actor: record.actor,
    actorKind: record.actor_kind,
    detail: record.detail,
    occurredAt: record.occurred_at,
    receivedAt: record.received_at,
    decision: record.decision,
    reason: record.reason,
    runId: record.run_id,
  };
}
