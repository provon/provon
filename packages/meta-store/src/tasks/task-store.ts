import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm';
import {
  AGENT_TASK_CANCEL_ACK_TIMEOUT_MS,
  AGENT_TASK_MAX_ATTEMPTS,
  AGENT_TASK_MAX_MESSAGES,
  AGENT_TASK_REDELIVERY_GRACE_MS,
  AGENT_TASK_RUNNER_OFFLINE_GRACE_MS,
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
  primaryTaskSourceFolder,
  reclaimExpiredAgentTaskRun,
  type AcceptAgentTaskInput,
  type AddAgentTaskCommentInput,
  type AgentTask,
  type AgentTaskAttachment,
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
  type EnqueueAgentTaskRunInput,
  type RegisterTaskRunnerInput,
  type TaskRunner,
  type TaskRunnerHeartbeatResult,
  type TaskSourceFolder,
  type TaskSourceFolders,
  type UpdateAgentTaskQuestionAnswerInput,
} from '@provon/tasks/tasks';
import {
  createAgentTaskCommentId,
  createAgentTaskId,
  createAgentTaskMessageId,
  createAgentTaskQuestionId,
  createAgentTaskRunId,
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
  projectTaskSourceFolders,
} from '../schema/tasks.js';

type TaskRunnerRow = typeof taskRunners.$inferSelect;
type AgentTaskRow = typeof agentTasks.$inferSelect;
type AgentTaskRunRow = typeof agentTaskRuns.$inferSelect;
type AgentTaskMessageRow = typeof agentTaskMessages.$inferSelect;
type AgentTaskCommentRow = typeof agentTaskComments.$inferSelect;
type AgentTaskQuestionRow = typeof agentTaskQuestions.$inferSelect;

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 1_000;
const DEFAULT_MESSAGE_LIMIT = 500;
const MAX_MESSAGE_LIMIT = 2_000;
const CLAIM_CANDIDATE_SCAN = 8;

function primaryFolderKey(folders: readonly TaskSourceFolder[]): string | null {
  const path = primaryTaskSourceFolder(folders)?.path.trim();
  if (!path) return null;
  return path.replace(/[\\/]+$/, '') || path;
}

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
      attachments: input.attachments ?? [],
      context_refs: input.contextRefs,
      source_folders: input.sourceFolders,
      stage: 'queued',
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
      resume_agent_session_id: null,
      agent_session_id: null,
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
    await this.db.batch([
      this.db.insert(agentTasks).values(taskToRow(task)),
      this.db.insert(agentTaskRuns).values(runToRow(run)),
      this.db
        .update(taskRunners)
        .set({ wakeSeq: sql`${taskRunners.wakeSeq} + 1`, updatedAt: input.now })
        .where(and(eq(taskRunners.projectId, input.projectId), eq(taskRunners.id, input.runnerId))),
    ]);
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

  async listTasksByIds(projectId: string, taskIds: readonly string[]): Promise<AgentTask[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(agentTasks)
      .where(and(eq(agentTasks.projectId, projectId), inArray(agentTasks.id, [...taskIds])))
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
      attachments: input.attachments ?? [],
      reply_to_comment_id: input.replyToCommentId ?? null,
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
        attachments: [],
        reply_to_comment_id: null,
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
    const next = applyAgentTaskEnqueued(existing, input.now);
    const comment: AgentTaskComment | null = input.comment
      ? {
          id: createAgentTaskCommentId(),
          task_id: input.taskId,
          kind: input.comment.kind,
          author_type: input.comment.authorType,
          author_id: input.comment.authorId,
          body: input.comment.body,
          attachments: input.comment.attachments ?? [],
          reply_to_comment_id: null,
          created_at: input.now,
        }
      : null;
    const run: AgentTaskRun = {
      id: createAgentTaskRunId(),
      project_id: input.projectId,
      task_id: input.taskId,
      runner_id: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoning_effort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resume_agent_session_id: input.run.resumeAgentSessionId,
      agent_session_id: null,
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
    const gatedTask = () =>
      and(
        eq(agentTasks.projectId, input.projectId),
        eq(agentTasks.id, input.taskId),
        sql`changes() = 1`,
      );
    const statements = [
      this.db
        .update(agentTasks)
        .set(taskWorkColumns(next))
        .where(
          and(
            eq(agentTasks.projectId, input.projectId),
            eq(agentTasks.id, input.taskId),
            eq(agentTasks.stage, input.expectedStage),
          ),
        )
        .returning(),
      ...(comment
        ? [
            this.db.insert(agentTaskComments).select((query) =>
              query
                .select({
                  projectId: sql`${input.projectId}`.as('project_id'),
                  id: sql`${comment.id}`.as('id'),
                  taskId: sql`${input.taskId}`.as('task_id'),
                  kind: sql`${comment.kind}`.as('kind'),
                  authorType: sql`${comment.author_type}`.as('author_type'),
                  authorId: sql`${comment.author_id}`.as('author_id'),
                  body: sql`${comment.body}`.as('body'),
                  attachments: sql`${JSON.stringify(comment.attachments)}`.as('attachments'),
                  replyToCommentId: sql`null`.as('reply_to_comment_id'),
                  createdAt: sql`${comment.created_at}`.as('created_at'),
                })
                .from(agentTasks)
                .where(gatedTask()),
            ),
          ]
        : []),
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
            resumeAgentSessionId: nullableSql(run.resume_agent_session_id).as(
              'resume_agent_session_id',
            ),
            agentSessionId: nullableSql(run.agent_session_id).as('agent_session_id'),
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
          .where(gatedTask()),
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
    ];
    const results = await this.db.batch(
      statements as unknown as Parameters<typeof this.db.batch>[0],
    );
    const updated = results[0] as unknown as AgentTaskRow[];
    if (!updated?.[0]) return null;
    return { task: taskFromRow(updated[0]), run, comment };
  }

  async answerQuestion(
    input: AnswerAgentTaskQuestionInput,
  ): Promise<{ task: AgentTask; question: AgentTaskQuestion; run: AgentTaskRun } | null> {
    const existing = await this.getTask(input.projectId, input.taskId);
    if (!existing || existing.stage !== 'needs_input') return null;
    const next = applyAgentTaskEnqueued(existing, input.now);
    const run: AgentTaskRun = {
      id: createAgentTaskRunId(),
      project_id: input.projectId,
      task_id: input.taskId,
      runner_id: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoning_effort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resume_agent_session_id: input.run.resumeAgentSessionId,
      agent_session_id: null,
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
    // in needs_input on this open question), and every later statement applies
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
            eq(agentTasks.stage, 'needs_input'),
            sql`exists (select 1 from ${agentTaskQuestions} where ${agentTaskQuestions.projectId} = ${input.projectId} and ${agentTaskQuestions.taskId} = ${input.taskId} and ${agentTaskQuestions.id} = ${input.questionId} and ${agentTaskQuestions.status} = 'open')`,
          ),
        )
        .returning(),
      this.db
        .update(agentTaskQuestions)
        .set({
          status: 'answered',
          answer: input.answer,
          answerAttachments: input.attachments ?? [],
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
            resumeAgentSessionId: nullableSql(run.resume_agent_session_id).as(
              'resume_agent_session_id',
            ),
            agentSessionId: nullableSql(run.agent_session_id).as('agent_session_id'),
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
    await this.reclaimExpiredLeases(input.projectId, input.now, input.runnerId);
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
    const binding = await this.db
      .select({ folders: projectTaskSourceFolders.folders })
      .from(projectTaskSourceFolders)
      .where(
        and(
          eq(projectTaskSourceFolders.projectId, input.projectId),
          eq(projectTaskSourceFolders.deviceId, runner.device_id),
        ),
      )
      .get();
    // Runs on the same computer share files; serialize work that targets the
    // same primary folder so two agents never edit it at the same time.
    const deviceRunners = await this.db
      .select({ id: taskRunners.id })
      .from(taskRunners)
      .where(
        and(eq(taskRunners.projectId, input.projectId), eq(taskRunners.deviceId, runner.device_id)),
      )
      .all();
    const activeTasks = await this.db
      .select({ sourceFolders: agentTasks.sourceFolders })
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
          inArray(
            agentTaskRuns.runnerId,
            deviceRunners.map((candidate) => candidate.id),
          ),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .all();
    const busyFolders = new Set(
      activeTasks
        .map((task) => primaryFolderKey(task.sourceFolders))
        .filter((key): key is string => key !== null),
    );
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
      const effectiveFolders =
        binding && binding.folders.length > 0 ? binding.folders : candidate.sourceFolders;
      const folderKey = primaryFolderKey(effectiveFolders);
      if (folderKey !== null && busyFolders.has(folderKey)) continue;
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
      if (JSON.stringify(effectiveFolders) !== JSON.stringify(candidate.sourceFolders)) {
        await this.db
          .update(agentTasks)
          .set({ sourceFolders: effectiveFolders })
          .where(and(eq(agentTasks.projectId, input.projectId), eq(agentTasks.id, next.task_id)));
      }
      return {
        ...runFromRow(updated[0]),
        context_refs: candidate.contextRefs,
        source_folders: effectiveFolders,
        attachments: await this.listTaskAttachments(input.projectId, next.task_id),
      };
    }
    return null;
  }

  private async listTaskAttachments(
    projectId: string,
    taskId: string,
  ): Promise<AgentTaskAttachment[]> {
    const [taskRow, commentRows, questionRows] = await Promise.all([
      this.db
        .select({ attachments: agentTasks.attachments })
        .from(agentTasks)
        .where(and(eq(agentTasks.projectId, projectId), eq(agentTasks.id, taskId)))
        .limit(1)
        .get(),
      this.db
        .select({ attachments: agentTaskComments.attachments })
        .from(agentTaskComments)
        .where(
          and(eq(agentTaskComments.projectId, projectId), eq(agentTaskComments.taskId, taskId)),
        )
        .orderBy(asc(agentTaskComments.createdAt), asc(agentTaskComments.id))
        .all(),
      this.db
        .select({ attachments: agentTaskQuestions.answerAttachments })
        .from(agentTaskQuestions)
        .where(
          and(eq(agentTaskQuestions.projectId, projectId), eq(agentTaskQuestions.taskId, taskId)),
        )
        .orderBy(asc(agentTaskQuestions.askedAt), asc(agentTaskQuestions.id))
        .all(),
    ]);
    return [
      ...(taskRow?.attachments ?? []),
      ...commentRows.flatMap((row) => row.attachments ?? []),
      ...questionRows.flatMap((row) => row.attachments ?? []),
    ];
  }

  async markRunRunning(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    now: number,
  ): Promise<AgentTaskRun | null> {
    const existing = await this.getRun(projectId, runId);
    if (!existing || existing.runner_id !== runnerId || existing.attempts !== attempt) return null;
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
          eq(agentTaskRuns.attempts, attempt),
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
    attempt: number,
    messages: readonly AppendAgentTaskMessageInput[],
  ): Promise<number> {
    if (messages.length === 0) return 0;
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId || run.attempts !== attempt) return 0;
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
    const reportedAgentSessionId = lastMessageAgentSessionId(messages);
    if (reportedAgentSessionId && reportedAgentSessionId !== run.agent_session_id) {
      await this.db
        .update(agentTaskRuns)
        .set({ agentSessionId: reportedAgentSessionId })
        .where(
          and(
            eq(agentTaskRuns.projectId, projectId),
            eq(agentTaskRuns.id, runId),
            eq(agentTaskRuns.attempts, attempt),
          ),
        );
    }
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
    attempt: number,
    result: Record<string, unknown>,
    now: number,
  ): Promise<AgentTaskRun | null> {
    return this.settleActiveRun(projectId, runnerId, runId, {
      attempt,
      run: (run) => applyAgentTaskRunComplete(run, now, result),
      taskStage: 'review',
      checkpoint: result,
      now,
    });
  }

  async failRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    failureReason: string,
    errorMessage: string,
    now: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun | null> {
    return this.settleActiveRun(projectId, runnerId, runId, {
      attempt,
      run: (run) => applyAgentTaskRunFailure(run, now, failureReason, errorMessage, checkpoint),
      taskStage: 'needs_input',
      ...(checkpoint !== undefined ? { checkpoint } : {}),
      now,
    });
  }

  async askRunQuestion(
    input: AskAgentTaskQuestionInput,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTask } | null> {
    const existing = await this.getRun(input.projectId, input.runId);
    if (!existing || existing.runner_id !== input.runnerId || existing.attempts !== input.attempt)
      return null;
    if (!isAgentTaskActiveRunStatus(existing.status)) return null;
    if (existing.cancel_requested_at !== null) {
      // The team asked to cancel: settle as canceled instead of parking the
      // task on a question nobody is waiting to answer.
      await this.settleActiveRun(input.projectId, input.runnerId, input.runId, {
        attempt: input.attempt,
        run: (run) => applyAgentTaskRunCancelAck(run, input.now, input.result),
        taskStage: 'canceled',
        checkpoint: input.result,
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
          eq(agentTaskRuns.attempts, input.attempt),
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
      answer_attachments: [],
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
    attempt: number,
    now: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun | null> {
    return this.settleActiveRun(projectId, runnerId, runId, {
      attempt,
      run: (run) => applyAgentTaskRunCancelAck(run, now, checkpoint),
      taskStage: 'canceled',
      ...(checkpoint !== undefined ? { checkpoint } : {}),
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
      const activeRun = runFromRow(active);
      const runner = await this.getRunner(projectId, active.runnerId);
      if (runner && isTaskRunnerOnline(runner, now)) {
        // The runner is reachable: ask it to stop the agent process, then wait
        // for its acknowledgement (or the cancel timeout in reconciliation).
        const nextRun = applyAgentTaskRunCancelRequest(activeRun, now);
        if (nextRun === activeRun) return { task: existing, run: activeRun };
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
          run: updated[0] ? runFromRow(updated[0]) : activeRun,
        };
      }
      // No reachable runner can acknowledge: settle the cancellation locally so
      // the task is not locked. Stale runner reports are rejected on arrival.
      const cancelled = await this.settleActiveRun(projectId, active.runnerId, active.id, {
        run: (run) => applyAgentTaskRunCancelAck(run, now),
        taskStage: 'canceled',
        now,
      });
      if (!cancelled) return { task: existing, run: null };
      const task = (await this.getTask(projectId, taskId)) ?? { ...existing, stage: 'canceled' };
      return { task, run: cancelled };
    }
    const queued = runs.filter((row) => row.status === 'queued');
    let cancelledRun: AgentTaskRun | null = null;
    for (const row of queued) {
      const nextRun = applyAgentTaskRunCancelRequest(runFromRow(row), now);
      const updated = await this.db
        .update(agentTaskRuns)
        .set(runStatusColumns(nextRun))
        .where(
          and(
            eq(agentTaskRuns.projectId, projectId),
            eq(agentTaskRuns.id, row.id),
            eq(agentTaskRuns.status, 'queued'),
          ),
        )
        .returning();
      const settled = updated[0] ? runFromRow(updated[0]) : nextRun;
      cancelledRun ??= settled;
    }
    await this.withdrawOpenQuestions(projectId, taskId);
    const nextTask = applyAgentTaskCanceled(existing, now);
    const updatedTask = await this.db
      .update(agentTasks)
      .set(taskWorkColumns(nextTask))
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

  /**
   * Re-align server-owned task state with time. Called before task reads and
   * claims so a lost runner or an unacknowledged cancellation cannot leave a
   * task in progress forever without a background lease of its own.
   */
  async reconcileProjectTasks(projectId: string, now: number): Promise<void> {
    await this.reclaimExpiredLeases(projectId, now);

    const cancelCutoff = now - AGENT_TASK_CANCEL_ACK_TIMEOUT_MS;
    const pendingCancels = await this.db
      .select()
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
          isNotNull(agentTaskRuns.cancelRequestedAt),
          lte(agentTaskRuns.cancelRequestedAt, cancelCutoff),
        ),
      )
      .all();
    for (const row of pendingCancels) {
      await this.settleActiveRun(projectId, row.runnerId, row.id, {
        run: (run) => applyAgentTaskRunCancelAck(run, now),
        taskStage: 'canceled',
        now,
      });
    }

    const offlineCutoff = now - AGENT_TASK_RUNNER_OFFLINE_GRACE_MS;
    const runners = await this.listRunners(projectId);
    const runnerById = new Map(runners.map((runner) => [runner.id, runner]));
    const activeRows = await this.db
      .select()
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
          isNull(agentTaskRuns.cancelRequestedAt),
        ),
      )
      .all();
    for (const row of activeRows) {
      const runner = runnerById.get(row.runnerId);
      if (runner && isTaskRunnerOnline(runner, now)) continue;
      if (runner && runner.last_seen_at > offlineCutoff) continue;
      await this.settleActiveRun(projectId, row.runnerId, row.id, {
        run: (run) =>
          applyAgentTaskRunFailure(
            run,
            now,
            'runner_lost',
            'The runner stopped reporting before the task finished.',
          ),
        taskStage: 'needs_input',
        now,
      });
    }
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
    fromStages?: readonly AgentTaskStage[],
  ): Promise<void> {
    const conditions = [
      eq(agentTasks.projectId, projectId),
      eq(agentTasks.id, taskId),
      notInArray(agentTasks.stage, ['accepted', 'canceled']),
    ];
    if (fromStages && fromStages.length > 0) {
      conditions.push(inArray(agentTasks.stage, [...fromStages]));
    }
    await this.db
      .update(agentTasks)
      .set({ stage, updatedAt: now })
      .where(and(...conditions));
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
      attempt?: number;
      run: (run: AgentTaskRun) => AgentTaskRun;
      taskStage: AgentTaskStage;
      checkpoint?: Record<string, unknown>;
      now: number;
    },
  ): Promise<AgentTaskRun | null> {
    const existing = await this.getRun(projectId, runId);
    if (!existing || existing.runner_id !== runnerId) return null;
    if (transition.attempt !== undefined && existing.attempts !== transition.attempt) {
      return null;
    }
    if (isAgentTaskTerminalRunStatus(existing.status)) return existing;
    if (!isAgentTaskActiveRunStatus(existing.status)) return null;
    // A pending cancel request wins over whatever the runner reports: the task
    // ends canceled instead of silently dropping the user's request.
    const cancelPending = existing.cancel_requested_at !== null;
    const next = cancelPending
      ? applyAgentTaskRunCancelAck(existing, transition.now, transition.checkpoint)
      : transition.run(existing);
    const updated = await this.db
      .update(agentTaskRuns)
      .set(runStatusColumns(next))
      .where(
        and(
          eq(agentTaskRuns.projectId, projectId),
          eq(agentTaskRuns.id, runId),
          eq(agentTaskRuns.runnerId, runnerId),
          ...(transition.attempt !== undefined
            ? [eq(agentTaskRuns.attempts, transition.attempt)]
            : []),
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
      const current = runFromRow(row);
      if (current.attempts >= current.max_attempts) {
        const failed = applyAgentTaskRunFailure(
          current,
          now,
          'delivery_lost',
          'The runner never received this run after repeated delivery attempts.',
        );
        const updated = await this.db
          .update(agentTaskRuns)
          .set(runStatusColumns(failed))
          .where(
            and(
              eq(agentTaskRuns.projectId, projectId),
              eq(agentTaskRuns.id, row.id),
              eq(agentTaskRuns.status, 'dispatched'),
            ),
          )
          .returning();
        if (updated[0]) {
          await this.moveTaskStage(current.task_id, projectId, 'needs_input', now);
        }
        continue;
      }
      const updated = await this.db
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
        )
        .returning();
      if (updated[0]) {
        await this.moveTaskStage(current.task_id, projectId, 'queued', now, ['working']);
      }
    }
  }

  private async reclaimExpiredLeases(
    projectId: string,
    now: number,
    runnerId?: string,
  ): Promise<void> {
    const conditions = [
      eq(agentTaskRuns.projectId, projectId),
      eq(agentTaskRuns.status, 'dispatched'),
      lte(agentTaskRuns.leaseExpiresAt, now),
    ];
    if (runnerId) conditions.push(eq(agentTaskRuns.runnerId, runnerId));
    const stale = await this.db
      .select()
      .from(agentTaskRuns)
      .where(and(...conditions))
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
      if (!updated[0]) continue;
      if (updated[0].status === 'failed') {
        await this.moveTaskStage(next.task_id, projectId, 'needs_input', now);
      } else {
        await this.moveTaskStage(next.task_id, projectId, 'queued', now, ['working']);
      }
    }
  }
}

/** Bind a nullable scalar in an insert-select list; drizzle omits `null`/`undefined` in sql templates. */
function lastMessageAgentSessionId(
  messages: readonly AppendAgentTaskMessageInput[],
): string | null {
  let agentSessionId: string | null = null;
  for (const message of messages) {
    const value = message.payload['agent_session_id'];
    if (typeof value === 'string' && value.trim()) agentSessionId = value.trim();
  }
  return agentSessionId;
}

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
    attachments: row.attachments ?? [],
    context_refs: row.contextRefs,
    source_folders: row.sourceFolders,
    stage: row.stage,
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
    resume_agent_session_id: row.resumeAgentSessionId,
    agent_session_id: row.agentSessionId,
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
    attachments: row.attachments ?? [],
    reply_to_comment_id: row.replyToCommentId ?? null,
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
    answer_attachments: row.answerAttachments ?? [],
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
    attachments: task.attachments,
    contextRefs: task.context_refs,
    sourceFolders: task.source_folders,
    stage: task.stage,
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
    resumeAgentSessionId: run.resume_agent_session_id,
    agentSessionId: run.agent_session_id,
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
    agentSessionId: run.agent_session_id,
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
    attachments: comment.attachments,
    replyToCommentId: comment.reply_to_comment_id,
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
    answerAttachments: question.answer_attachments,
    answeredByType: question.answered_by_type,
    answeredById: question.answered_by_id,
    answeredAt: question.answered_at,
  };
}
