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
  notExists,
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
  canReuseTaskRunnerCheck,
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
  type AgentTaskListOptions,
  type AgentTaskListPage,
  type AgentTaskMessage,
  type AgentTaskMessageKind,
  type AgentTaskQuestion,
  type AgentTaskQueuedFollowUp,
  type AgentTaskRun,
  type AgentTaskRunClaim,
  type AgentTaskRunStatus,
  type AgentTaskStage,
  type AgentTaskStore,
  type AddAgentTaskQueuedFollowUpInput,
  type AnswerAgentTaskQuestionInput,
  type AppendAgentTaskMessageInput,
  type AskAgentTaskQuestionInput,
  type ClaimNextAgentTaskRunInput,
  type CreateAgentTaskInput,
  type DisconnectTaskRunnersResult,
  type EnqueueAgentTaskRunInput,
  type EnqueueQueuedFollowUpInput,
  type FinishTaskRunnerCheckInput,
  type RegisterTaskRunnerInput,
  type TaskRunner,
  type TaskRunnerCheck,
  type TaskRunnerHeartbeatResult,
  type TaskRunnerLaunchProfile,
  type TaskSourceFolder,
  type TaskSourceFolders,
  type UpdateAgentTaskQuestionAnswerInput,
  type UpdateAgentTaskQueuedFollowUpInput,
  encodeAgentTaskListCursor,
  decodeAgentTaskListCursor,
  agentTaskListRank,
} from '@provon/tasks/tasks';
import {
  createAgentTaskCommentId,
  createAgentTaskId,
  createAgentTaskMessageId,
  createAgentTaskQuestionId,
  createAgentTaskQueuedFollowUpId,
  createAgentTaskRunId,
  createTaskRunnerCheckId,
  createTaskRunnerId,
} from '@provon/tasks/task-ids';
import type { TasksDb } from '../db/scopes.js';
import {
  taskRunners,
  taskRunnerChecks,
  disabledAgentProviders,
  agentTasks,
  agentTaskRuns,
  agentTaskMessages,
  agentTaskComments,
  agentTaskQuestions,
  agentTaskQueuedFollowUps,
  projectTaskSourceFolders,
} from '../schema/tasks.js';
import { projects } from '../schema/tenancy.js';

type TaskRunnerRow = typeof taskRunners.$inferSelect;
type TaskRunnerCheckRow = typeof taskRunnerChecks.$inferSelect;
type AgentTaskRow = typeof agentTasks.$inferSelect;
type AgentTaskRunRow = typeof agentTaskRuns.$inferSelect;
type AgentTaskMessageRow = typeof agentTaskMessages.$inferSelect;
type AgentTaskCommentRow = typeof agentTaskComments.$inferSelect;
type AgentTaskQuestionRow = typeof agentTaskQuestions.$inferSelect;
type AgentTaskQueuedFollowUpRow = typeof agentTaskQueuedFollowUps.$inferSelect;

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
    const rows = await this.db
      .insert(taskRunners)
      .values({
        organizationId: input.organizationId,
        id: createTaskRunnerId(),
        deviceId: input.deviceId,
        deviceName: input.deviceName,
        agent: input.agent,
        agentVersion: input.agentVersion,
        status: 'online',
        capabilities: input.capabilities,
        acceptingTasks: true,
        launchProfile: { command: null, arguments: [] },
        credentialKeyId: input.credentialKeyId,
        agentCredentialKeyId: input.agentCredentialKeyId,
        disconnectedAt: null,
        maxConcurrentTasks: DEFAULT_TASK_RUNNER_MAX_CONCURRENT_TASKS,
        wakeSeq: 0,
        lastSeenAt: input.now,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoUpdate({
        target: [taskRunners.organizationId, taskRunners.deviceId, taskRunners.agent],
        set: {
          deviceName: input.deviceName,
          agentVersion: input.agentVersion,
          status: 'online',
          capabilities: input.capabilities,
          credentialKeyId: input.credentialKeyId,
          agentCredentialKeyId: input.agentCredentialKeyId,
          disconnectedAt: null,
          lastSeenAt: input.now,
          updatedAt: input.now,
        },
      })
      .returning();
    return runnerFromRow(rows[0]!);
  }

  async heartbeatRunner(
    organizationId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerHeartbeatResult | null> {
    const rows = await this.db
      .update(taskRunners)
      .set({ status: 'online', lastSeenAt: now, updatedAt: now })
      .where(
        and(
          eq(taskRunners.organizationId, organizationId),
          eq(taskRunners.id, runnerId),
          isNull(taskRunners.disconnectedAt),
        ),
      )
      .returning();
    const runner = rows[0];
    if (!runner) return null;
    const cancelRows = await this.db
      .select({ id: agentTaskRuns.id })
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.runnerId, runnerId),
          isNotNull(agentTaskRuns.cancelRequestedAt),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .all();
    return {
      runner: runnerFromRow(runner),
      cancelRunIds: cancelRows.map((row) => row.id),
      check: await this.claimPendingCheck(runner, now),
    };
  }

  private async claimPendingCheck(
    runner: TaskRunnerRow,
    now: number,
  ): Promise<TaskRunnerCheck | null> {
    const candidates = await this.db
      .select()
      .from(taskRunnerChecks)
      .where(and(eq(taskRunnerChecks.runnerId, runner.id), eq(taskRunnerChecks.status, 'pending')))
      .orderBy(desc(taskRunnerChecks.createdAt), desc(taskRunnerChecks.id))
      .limit(1)
      .all();
    const candidate = candidates[0];
    if (!candidate) return null;
    const updated = await this.db
      .update(taskRunnerChecks)
      .set({ status: 'running', updatedAt: now })
      .where(
        and(
          eq(taskRunnerChecks.id, candidate.id),
          eq(taskRunnerChecks.status, 'pending'),
          sql`exists (
            select 1 from ${taskRunners}
            where ${taskRunners.id} = ${runner.id}
              and ${taskRunners.disconnectedAt} is null
          )`,
        ),
      )
      .returning();
    return updated[0] ? checkFromRow(updated[0]) : null;
  }

  async markRunnerOffline(organizationId: string, runnerId: string, now: number): Promise<void> {
    await this.db
      .update(taskRunners)
      .set({ status: 'offline', updatedAt: now })
      .where(and(eq(taskRunners.organizationId, organizationId), eq(taskRunners.id, runnerId)));
  }

  async getRunner(organizationId: string, runnerId: string): Promise<TaskRunner | null> {
    const row = await this.db
      .select()
      .from(taskRunners)
      .where(and(eq(taskRunners.organizationId, organizationId), eq(taskRunners.id, runnerId)))
      .limit(1)
      .get();
    return row ? runnerFromRow(row) : null;
  }

  async listDisabledAgentProviders(organizationId: string): Promise<string[]> {
    const rows = await this.db
      .select({ agent: disabledAgentProviders.agent })
      .from(disabledAgentProviders)
      .where(eq(disabledAgentProviders.organizationId, organizationId))
      .all();
    return rows.map(({ agent }) => agent);
  }

  async setAgentProviderEnabled(
    organizationId: string,
    agent: string,
    enabled: boolean,
  ): Promise<void> {
    if (enabled) {
      await this.db
        .delete(disabledAgentProviders)
        .where(
          and(
            eq(disabledAgentProviders.organizationId, organizationId),
            eq(disabledAgentProviders.agent, agent),
          ),
        );
    } else {
      await this.db
        .insert(disabledAgentProviders)
        .values({ organizationId, agent })
        .onConflictDoNothing();
    }
  }

  async listRunners(organizationId: string): Promise<TaskRunner[]> {
    const rows = await this.db
      .select()
      .from(taskRunners)
      .where(
        and(eq(taskRunners.organizationId, organizationId), isNull(taskRunners.disconnectedAt)),
      )
      .orderBy(asc(taskRunners.createdAt), asc(taskRunners.id))
      .all();
    return rows.map(runnerFromRow);
  }

  async updateRunnerAcceptingTasks(
    organizationId: string,
    runnerId: string,
    acceptingTasks: boolean,
    now: number,
  ): Promise<TaskRunner | null> {
    const updated = await this.db
      .update(taskRunners)
      .set({ acceptingTasks, updatedAt: now })
      .where(
        and(
          eq(taskRunners.organizationId, organizationId),
          eq(taskRunners.id, runnerId),
          isNull(taskRunners.disconnectedAt),
        ),
      )
      .returning();
    return updated[0] ? runnerFromRow(updated[0]) : null;
  }

  async updateRunnerLaunchProfile(
    organizationId: string,
    runnerId: string,
    launchProfile: TaskRunnerLaunchProfile,
    now: number,
  ): Promise<TaskRunner | null> {
    const updated = await this.db
      .update(taskRunners)
      .set({ launchProfile, updatedAt: now })
      .where(
        and(
          eq(taskRunners.organizationId, organizationId),
          eq(taskRunners.id, runnerId),
          isNull(taskRunners.disconnectedAt),
        ),
      )
      .returning();
    return updated[0] ? runnerFromRow(updated[0]) : null;
  }

  async disconnectRunnersForDevice(
    organizationId: string,
    deviceId: string,
    now: number,
  ): Promise<DisconnectTaskRunnersResult> {
    const updated = await this.db
      .update(taskRunners)
      .set({ status: 'offline', disconnectedAt: now, updatedAt: now })
      .where(
        and(
          eq(taskRunners.organizationId, organizationId),
          eq(taskRunners.deviceId, deviceId),
          isNull(taskRunners.disconnectedAt),
        ),
      )
      .returning();
    const runners = await this.db
      .select()
      .from(taskRunners)
      .where(
        and(eq(taskRunners.organizationId, organizationId), eq(taskRunners.deviceId, deviceId)),
      )
      .orderBy(asc(taskRunners.createdAt), asc(taskRunners.id))
      .all();
    return {
      newlyDisconnected: updated.map(runnerFromRow),
      runners: runners.map(runnerFromRow),
    };
  }

  async requestRunnerCheck(
    organizationId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerCheck | null> {
    const runner = await this.getRunner(organizationId, runnerId);
    if (!runner || runner.disconnected_at !== null) return null;
    const active = await this.db
      .select()
      .from(taskRunnerChecks)
      .where(
        and(
          eq(taskRunnerChecks.organizationId, organizationId),
          eq(taskRunnerChecks.runnerId, runnerId),
          inArray(taskRunnerChecks.status, ['pending', 'running']),
        ),
      )
      .orderBy(desc(taskRunnerChecks.createdAt), desc(taskRunnerChecks.id))
      .all();
    for (const row of active) {
      const check = checkFromRow(row);
      if (canReuseTaskRunnerCheck(check, now)) return check;
    }
    const inserted = await this.db
      .insert(taskRunnerChecks)
      .values({
        id: createTaskRunnerCheckId(),
        organizationId,
        runnerId,
        status: 'pending',
        result: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      })
      .returning();
    return inserted[0] ? checkFromRow(inserted[0]) : null;
  }

  async finishRunnerCheck(input: FinishTaskRunnerCheckInput): Promise<TaskRunnerCheck | null> {
    const updated = await this.db
      .update(taskRunnerChecks)
      .set({
        status: input.result !== null ? 'completed' : 'failed',
        result: input.result,
        error: input.error,
        completedAt: input.now,
        updatedAt: input.now,
      })
      .where(
        and(
          eq(taskRunnerChecks.organizationId, input.organizationId),
          eq(taskRunnerChecks.runnerId, input.runnerId),
          eq(taskRunnerChecks.id, input.checkId),
          eq(taskRunnerChecks.status, 'running'),
        ),
      )
      .returning();
    return updated[0] ? checkFromRow(updated[0]) : null;
  }

  async listLatestRunnerChecks(
    organizationId: string,
    runnerIds: readonly string[],
  ): Promise<TaskRunnerCheck[]> {
    if (runnerIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(taskRunnerChecks)
      .where(
        and(
          eq(taskRunnerChecks.organizationId, organizationId),
          inArray(taskRunnerChecks.runnerId, [...runnerIds]),
        ),
      )
      .orderBy(desc(taskRunnerChecks.createdAt), desc(taskRunnerChecks.id))
      .all();
    const seen = new Set<string>();
    const latest: TaskRunnerCheck[] = [];
    for (const row of rows) {
      if (seen.has(row.runnerId)) continue;
      seen.add(row.runnerId);
      latest.push(checkFromRow(row));
    }
    return latest;
  }

  async getRunnerForProject(projectId: string, runnerId: string): Promise<TaskRunner | null> {
    const organizationId = await this.organizationIdForProject(projectId);
    if (!organizationId) return null;
    return this.getRunner(organizationId, runnerId);
  }

  async listRunnersForProject(projectId: string): Promise<TaskRunner[]> {
    const organizationId = await this.organizationIdForProject(projectId);
    if (!organizationId) return [];
    const rows = await this.db
      .select()
      .from(taskRunners)
      .where(
        and(
          eq(taskRunners.organizationId, organizationId),
          eq(taskRunners.acceptingTasks, true),
          isNull(taskRunners.disconnectedAt),
        ),
      )
      .orderBy(asc(taskRunners.createdAt), asc(taskRunners.id))
      .all();
    return rows.map(runnerFromRow);
  }

  async reconcileOrganizationTasks(organizationId: string, now: number): Promise<void> {
    const projectIds = await this.projectIdsForOrganization(organizationId);
    for (const projectId of projectIds) {
      await this.reconcileProjectTasks(projectId, now);
    }
  }

  private async organizationIdForProject(projectId: string): Promise<string | null> {
    const row = await this.db
      .select({ organizationId: projects.orgId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1)
      .get();
    return row?.organizationId ?? null;
  }

  private async projectIdsForOrganization(organizationId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.orgId, organizationId))
      .all();
    return rows.map((row) => row.id);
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
        .where(eq(taskRunners.id, input.runnerId)),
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

  async listTasks(projectId: string, options: AgentTaskListOptions = {}): Promise<AgentTask[]> {
    return (await this.listTaskPage(projectId, options)).tasks;
  }

  async listTaskPage(
    projectId: string,
    options: AgentTaskListOptions = {},
  ): Promise<AgentTaskListPage> {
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
    const query = options.query?.trim().toLowerCase();
    if (query) {
      const pattern = `%${escapeLikePattern(query)}%`;
      conditions.push(sql`(
        lower(${agentTasks.prompt}) like ${pattern} escape '\\'
        or exists (
          select 1 from ${agentTaskComments}
          where ${agentTaskComments.projectId} = ${projectId}
            and ${agentTaskComments.taskId} = ${agentTasks.id}
            and lower(${agentTaskComments.body}) like ${pattern} escape '\\'
        )
        or exists (
          select 1 from ${agentTaskQuestions}
          where ${agentTaskQuestions.projectId} = ${projectId}
            and ${agentTaskQuestions.taskId} = ${agentTasks.id}
            and (
              lower(${agentTaskQuestions.text}) like ${pattern} escape '\\'
              or lower(coalesce(${agentTaskQuestions.answer}, '')) like ${pattern} escape '\\'
            )
        )
      )`);
    }
    const rank = agentTaskPrioritySql();
    if (options.cursor) {
      const cursor = decodeAgentTaskListCursor(options.cursor);
      if (!cursor) return { tasks: [], nextCursor: null };
      conditions.push(sql`(
        ${rank} > ${cursor.rank}
        or (${rank} = ${cursor.rank} and (
          ${agentTasks.updatedAt} < ${cursor.updatedAt}
          or (${agentTasks.updatedAt} = ${cursor.updatedAt} and ${agentTasks.id} < ${cursor.id})
        ))
      )`);
    }
    const rows = await this.db
      .select()
      .from(agentTasks)
      .where(and(...conditions))
      .orderBy(rank, desc(agentTasks.updatedAt), desc(agentTasks.id))
      .limit(limit + 1)
      .all();
    const pageRows = rows.slice(0, limit);
    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      rows.length > limit && last
        ? encodeAgentTaskListCursor({
            rank: agentTaskListRank(last.stage),
            updatedAt: last.updatedAt,
            id: last.id,
          })
        : null;
    return { tasks: pageRows.map(taskFromRow), nextCursor };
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

  async listTaskMessages(
    projectId: string,
    taskId: string,
    options: { limit?: number; kinds?: readonly AgentTaskMessageKind[] } = {},
  ): Promise<AgentTaskMessage[]> {
    const limit = clampLimit(options.limit, DEFAULT_MESSAGE_LIMIT, MAX_MESSAGE_LIMIT);
    const rows = await this.db
      .select({ message: agentTaskMessages })
      .from(agentTaskMessages)
      .innerJoin(
        agentTaskRuns,
        and(
          eq(agentTaskRuns.projectId, agentTaskMessages.projectId),
          eq(agentTaskRuns.id, agentTaskMessages.runId),
        ),
      )
      .where(
        and(
          eq(agentTaskMessages.projectId, projectId),
          eq(agentTaskMessages.taskId, taskId),
          options.kinds ? inArray(agentTaskMessages.kind, [...options.kinds]) : undefined,
        ),
      )
      .orderBy(desc(agentTaskRuns.createdAt), desc(agentTaskRuns.id), desc(agentTaskMessages.seq))
      .limit(limit)
      .all();
    return rows.map((row) => messageFromRow(row.message)).reverse();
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

  async listQueuedFollowUps(projectId: string, taskId: string): Promise<AgentTaskQueuedFollowUp[]> {
    const rows = await this.db
      .select()
      .from(agentTaskQueuedFollowUps)
      .where(
        and(
          eq(agentTaskQueuedFollowUps.projectId, projectId),
          eq(agentTaskQueuedFollowUps.taskId, taskId),
        ),
      )
      .orderBy(asc(agentTaskQueuedFollowUps.createdAt), asc(agentTaskQueuedFollowUps.id))
      .all();
    return rows.map(queuedFollowUpFromRow);
  }

  async listQueuedFollowUpsForTasks(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AgentTaskQueuedFollowUp[]> {
    if (taskIds.length === 0) return [];
    const rows = await this.db
      .select()
      .from(agentTaskQueuedFollowUps)
      .where(
        and(
          eq(agentTaskQueuedFollowUps.projectId, projectId),
          inArray(agentTaskQueuedFollowUps.taskId, [...taskIds]),
        ),
      )
      .orderBy(asc(agentTaskQueuedFollowUps.createdAt), asc(agentTaskQueuedFollowUps.id))
      .all();
    return rows.map(queuedFollowUpFromRow);
  }

  async addQueuedFollowUp(
    input: AddAgentTaskQueuedFollowUpInput,
  ): Promise<AgentTaskQueuedFollowUp | null> {
    const task = await this.getTask(input.projectId, input.taskId);
    if (!task || isAgentTaskClosed(task.stage)) return null;
    const followUp: AgentTaskQueuedFollowUp = {
      id: createAgentTaskQueuedFollowUpId(),
      task_id: input.taskId,
      author_type: input.authorType,
      author_id: input.authorId,
      body: input.body,
      attachments: input.attachments ?? [],
      ...(input.selection ? { selection: input.selection } : {}),
      created_at: input.now,
      updated_at: input.now,
    };
    await this.db
      .insert(agentTaskQueuedFollowUps)
      .values(queuedFollowUpToRow(input.projectId, followUp));
    await this.touchTask(input.projectId, input.taskId, input.now);
    return followUp;
  }

  async updateQueuedFollowUp(
    input: UpdateAgentTaskQueuedFollowUpInput,
  ): Promise<AgentTaskQueuedFollowUp | null> {
    const rows = await this.db
      .update(agentTaskQueuedFollowUps)
      .set({ body: input.body, updatedAt: input.now })
      .where(
        and(
          eq(agentTaskQueuedFollowUps.projectId, input.projectId),
          eq(agentTaskQueuedFollowUps.taskId, input.taskId),
          eq(agentTaskQueuedFollowUps.id, input.followUpId),
        ),
      )
      .returning();
    if (!rows[0]) return null;
    await this.touchTask(input.projectId, input.taskId, input.now);
    return queuedFollowUpFromRow(rows[0]);
  }

  async removeQueuedFollowUp(
    projectId: string,
    taskId: string,
    followUpId: string,
  ): Promise<boolean> {
    const rows = await this.db
      .delete(agentTaskQueuedFollowUps)
      .where(
        and(
          eq(agentTaskQueuedFollowUps.projectId, projectId),
          eq(agentTaskQueuedFollowUps.taskId, taskId),
          eq(agentTaskQueuedFollowUps.id, followUpId),
        ),
      )
      .returning({ id: agentTaskQueuedFollowUps.id });
    return rows.length > 0;
  }

  private async clearQueuedFollowUps(projectId: string, taskId: string): Promise<void> {
    await this.db
      .delete(agentTaskQueuedFollowUps)
      .where(
        and(
          eq(agentTaskQueuedFollowUps.projectId, projectId),
          eq(agentTaskQueuedFollowUps.taskId, taskId),
        ),
      );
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
          sql`not exists (select 1 from ${agentTaskQueuedFollowUps} where ${agentTaskQueuedFollowUps.projectId} = ${input.projectId} and ${agentTaskQueuedFollowUps.taskId} = ${input.taskId})`,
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
        .where(and(eq(taskRunners.id, input.run.runnerId), sql`changes() = 1`)),
    ];
    const results = await this.db.batch(
      statements as unknown as Parameters<typeof this.db.batch>[0],
    );
    const updated = results[0] as unknown as AgentTaskRow[];
    if (!updated?.[0]) return null;
    return { task: taskFromRow(updated[0]), run, comment };
  }

  async enqueueQueuedFollowUp(
    input: EnqueueQueuedFollowUpInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment } | null> {
    const existing = await this.getTask(input.projectId, input.taskId);
    if (!existing || existing.stage !== input.expectedStage) return null;
    const queued = await this.db
      .select({ id: agentTaskQueuedFollowUps.id })
      .from(agentTaskQueuedFollowUps)
      .where(
        and(
          eq(agentTaskQueuedFollowUps.projectId, input.projectId),
          eq(agentTaskQueuedFollowUps.taskId, input.taskId),
          eq(agentTaskQueuedFollowUps.id, input.followUpId),
        ),
      )
      .limit(1)
      .get();
    if (!queued) return null;
    const next = applyAgentTaskEnqueued(existing, input.now);
    const comment: AgentTaskComment = {
      id: createAgentTaskCommentId(),
      task_id: input.taskId,
      kind: input.comment.kind,
      author_type: input.comment.authorType,
      author_id: input.comment.authorId,
      body: input.comment.body,
      attachments: input.comment.attachments ?? [],
      reply_to_comment_id: null,
      created_at: input.now,
    };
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
    const results = await this.db.batch([
      this.db
        .update(agentTasks)
        .set(taskWorkColumns(next))
        .where(
          and(
            eq(agentTasks.projectId, input.projectId),
            eq(agentTasks.id, input.taskId),
            eq(agentTasks.stage, input.expectedStage),
            sql`exists (select 1 from ${agentTaskQueuedFollowUps} where ${agentTaskQueuedFollowUps.projectId} = ${input.projectId} and ${agentTaskQueuedFollowUps.taskId} = ${input.taskId} and ${agentTaskQueuedFollowUps.id} = ${input.followUpId})`,
          ),
        )
        .returning(),
      this.db
        .delete(agentTaskQueuedFollowUps)
        .where(
          and(
            eq(agentTaskQueuedFollowUps.projectId, input.projectId),
            eq(agentTaskQueuedFollowUps.taskId, input.taskId),
            eq(agentTaskQueuedFollowUps.id, input.followUpId),
            sql`changes() = 1`,
          ),
        ),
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
        .where(and(eq(taskRunners.id, input.run.runnerId), sql`changes() = 1`)),
    ]);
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
        .where(and(eq(taskRunners.id, input.run.runnerId), sql`changes() = 1`)),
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
    const runner = await this.getRunner(input.organizationId, input.runnerId);
    if (!runner || !runner.accepting_tasks || runner.disconnected_at !== null) return null;
    const projectIds = await this.projectIdsForOrganization(input.organizationId);
    for (const projectId of projectIds) {
      await this.reclaimExpiredLeases(projectId, input.now, input.runnerId);
      if (input.heldRunIds !== undefined) {
        await this.redeliverUnheldRuns(projectId, input.runnerId, input.heldRunIds, input.now);
      }
    }
    if (!isTaskRunnerOnline(runner, input.now)) return null;
    const runnerDispatchable = sql`exists (
      select 1 from ${taskRunners}
      where ${taskRunners.id} = ${input.runnerId}
        and ${taskRunners.organizationId} = ${input.organizationId}
        and ${taskRunners.acceptingTasks} = true
        and ${taskRunners.disconnectedAt} is null
    )`;
    const providerEnabled = notExists(
      this.db
        .select({ agent: disabledAgentProviders.agent })
        .from(disabledAgentProviders)
        .where(
          and(
            eq(disabledAgentProviders.organizationId, input.organizationId),
            eq(disabledAgentProviders.agent, runner.agent),
          ),
        ),
    );
    const activeRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(agentTaskRuns)
      .where(
        and(
          eq(agentTaskRuns.runnerId, input.runnerId),
          inArray(agentTaskRuns.status, ['dispatched', 'running']),
        ),
      )
      .get();
    const active = Number(activeRow?.count ?? 0);
    if (active >= runner.max_concurrent_tasks) return null;
    // Runs on the same computer share files; serialize work that targets the
    // same primary folder so two agents never edit it at the same time.
    const deviceRunners = await this.db
      .select({ id: taskRunners.id })
      .from(taskRunners)
      .where(
        and(
          eq(taskRunners.organizationId, input.organizationId),
          eq(taskRunners.deviceId, runner.device_id),
        ),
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
        workspaceStarted: sql<number>`exists (
          select 1 from agent_task_runs as prior
          where prior.project_id = ${agentTasks.projectId}
            and prior.task_id = ${agentTasks.id}
            and prior.attempts > 0
        )`,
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
          eq(agentTaskRuns.runnerId, input.runnerId),
          eq(agentTaskRuns.status, 'queued'),
          providerEnabled,
          notInArray(agentTasks.stage, ['accepted', 'canceled']),
        ),
      )
      .orderBy(asc(agentTaskRuns.createdAt), asc(agentTaskRuns.id))
      .limit(CLAIM_CANDIDATE_SCAN)
      .all();
    if (candidates.length === 0) return null;
    const bindings = new Map(
      (
        await this.db
          .select({
            projectId: projectTaskSourceFolders.projectId,
            folders: projectTaskSourceFolders.folders,
          })
          .from(projectTaskSourceFolders)
          .where(
            and(
              eq(projectTaskSourceFolders.deviceId, runner.device_id),
              inArray(projectTaskSourceFolders.projectId, [
                ...new Set(candidates.map((candidate) => candidate.run.projectId)),
              ]),
            ),
          )
          .all()
      ).map((row) => [row.projectId, row.folders]),
    );
    for (const candidate of candidates) {
      const projectId = candidate.run.projectId;
      const bindingFolders = bindings.get(projectId);
      // Once a task starts, every agent must see the same files, including uncommitted work.
      const effectiveFolders =
        !candidate.workspaceStarted && bindingFolders?.length
          ? bindingFolders
          : candidate.sourceFolders;
      const folderKey = primaryFolderKey(effectiveFolders);
      if (folderKey !== null && busyFolders.has(folderKey)) continue;
      const next = applyAgentTaskRunClaim(runFromRow(candidate.run), input.now, input.leaseMs);
      const updated = await this.db
        .update(agentTaskRuns)
        .set(runStatusColumns(next))
        .where(
          and(
            eq(agentTaskRuns.projectId, projectId),
            eq(agentTaskRuns.id, next.id),
            eq(agentTaskRuns.status, 'queued'),
            providerEnabled,
            runnerDispatchable,
          ),
        )
        .returning();
      if (!updated[0]) continue;
      await this.moveTaskStage(next.task_id, projectId, 'working', input.now);
      if (JSON.stringify(effectiveFolders) !== JSON.stringify(candidate.sourceFolders)) {
        await this.db
          .update(agentTasks)
          .set({ sourceFolders: effectiveFolders })
          .where(and(eq(agentTasks.projectId, projectId), eq(agentTasks.id, next.task_id)));
      }
      return {
        ...runFromRow(updated[0]),
        launch_profile: {
          command: runner.launch_profile.command,
          arguments: [...runner.launch_profile.arguments],
        },
        context_refs: candidate.contextRefs,
        source_folders: effectiveFolders,
        attachments: await this.listTaskAttachments(projectId, next.task_id),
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
      const runner = await this.getRunnerForProject(projectId, active.runnerId);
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
        await this.clearQueuedFollowUps(projectId, taskId);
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
    await this.clearQueuedFollowUps(projectId, taskId);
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
    const organizationId = await this.organizationIdForProject(projectId);
    const runners = organizationId ? await this.listRunners(organizationId) : [];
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
    const nextStage = cancelPending ? 'canceled' : transition.taskStage;
    await this.moveTaskStage(next.task_id, projectId, nextStage, transition.now);
    if (nextStage === 'canceled') await this.clearQueuedFollowUps(projectId, next.task_id);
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

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function agentTaskPrioritySql(): SQL {
  return sql<number>`case ${agentTasks.stage} when 'needs_input' then 0 when 'review' then 1 when 'working' then 2 when 'queued' then 3 else 4 end`;
}

function runnerFromRow(row: TaskRunnerRow): TaskRunner {
  return {
    id: row.id,
    organization_id: row.organizationId,
    device_id: row.deviceId,
    device_name: row.deviceName,
    agent: row.agent,
    agent_version: row.agentVersion,
    status: row.status,
    capabilities: row.capabilities,
    accepting_tasks: row.acceptingTasks,
    launch_profile: row.launchProfile,
    credential_key_id: row.credentialKeyId,
    agent_credential_key_id: row.agentCredentialKeyId,
    disconnected_at: row.disconnectedAt,
    max_concurrent_tasks: row.maxConcurrentTasks,
    wake_seq: row.wakeSeq,
    last_seen_at: row.lastSeenAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function checkFromRow(row: TaskRunnerCheckRow): TaskRunnerCheck {
  return {
    id: row.id,
    organization_id: row.organizationId,
    runner_id: row.runnerId,
    status: row.status,
    result: row.result,
    error: row.error,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    completed_at: row.completedAt,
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

function queuedFollowUpFromRow(row: AgentTaskQueuedFollowUpRow): AgentTaskQueuedFollowUp {
  return {
    id: row.id,
    task_id: row.taskId,
    author_type: row.authorType,
    author_id: row.authorId,
    body: row.body,
    attachments: row.attachments ?? [],
    ...(row.selection ? { selection: row.selection } : {}),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function queuedFollowUpToRow(
  projectId: string,
  followUp: AgentTaskQueuedFollowUp,
): typeof agentTaskQueuedFollowUps.$inferInsert {
  return {
    projectId,
    id: followUp.id,
    taskId: followUp.task_id,
    authorType: followUp.author_type,
    authorId: followUp.author_id,
    body: followUp.body,
    attachments: followUp.attachments,
    selection: followUp.selection,
    createdAt: followUp.created_at,
    updatedAt: followUp.updated_at,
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
