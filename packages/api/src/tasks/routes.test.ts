import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { ForbiddenError, type AuthResolver } from '@provon/auth/resolver';
import type { OrganizationRequestContext, RequestContext } from '@provon/auth/request-context';
import type { SessionUser } from '@provon/tenancy/session-user';
import type { MembershipRole } from '@provon/auth/access/roles';
import type { BlobStore } from '@provon/observability/blob-store';
import {
  AGENT_TASK_CANCEL_ACK_TIMEOUT_MS,
  AGENT_TASK_LEASE_MS,
  AGENT_TASK_RUNNER_OFFLINE_GRACE_MS,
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
  encodeAgentTaskListCursor,
  decodeAgentTaskListCursor,
  agentTaskListRank,
  isAgentTaskActiveRunStatus,
  isAgentTaskClosed,
  isAgentTaskTerminalRunStatus,
  isTaskRunnerOnline,
  reclaimExpiredAgentTaskRun,
  taskRunnerView,
  type AcceptAgentTaskInput,
  type AddAgentTaskCommentInput,
  type AddAgentTaskQueuedFollowUpInput,
  type AgentTask,
  type AgentTaskComment,
  type AgentTaskListOptions,
  type AgentTaskMessage,
  type AgentTaskQuestion,
  type AgentTaskQueuedFollowUp,
  type AgentTaskRun,
  type AgentTaskRunClaim,
  type AgentTaskStore,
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
import type { InboxStore, RecordInboxActivityInput } from '@provon/inbox/inbox-store';
import type { ProjectApiKeyStore } from '@provon/auth/credentials/project-api-key-store';
import { ProjectApiKeyService } from '../api-keys/service.js';
import { createTaskRoutes } from './routes.js';
import { TaskService } from './task-service.js';

const ORG = 'test-org';
const OTHER_ORG = 'other-org';
const PROJECT = 'test-project';
const SECOND_PROJECT = 'test-project-2';
const OTHER_PROJECT = 'other-project';
const PROJECT_ORGANIZATION: Record<string, string> = {
  [PROJECT]: ORG,
  [SECOND_PROJECT]: ORG,
  [OTHER_PROJECT]: OTHER_ORG,
};
const runCapabilities = ['tasks:run', 'tasks:read', 'tasks:write'];
const BASE = `/v1/projects/${PROJECT}`;
const SECOND_BASE = `/v1/projects/${SECOND_PROJECT}`;
const SOURCE_FOLDERS: TaskSourceFolder[] = [
  { path: '/workspace/project', primary: true },
  { path: '/workspace/dun-1', primary: false },
];

class MemoryAgentTaskStore implements AgentTaskStore {
  private readonly disabledProviders = new Map<string, Set<string>>();

  async listDisabledAgentProviders(organizationId: string): Promise<string[]> {
    return [...(this.disabledProviders.get(organizationId) ?? [])];
  }

  async setAgentProviderEnabled(
    organizationId: string,
    agent: string,
    enabled: boolean,
  ): Promise<void> {
    const disabled = this.disabledProviders.get(organizationId) ?? new Set<string>();
    if (enabled) disabled.delete(agent);
    else disabled.add(agent);
    this.disabledProviders.set(organizationId, disabled);
  }

  runners = new Map<string, TaskRunner>();
  checks = new Map<string, TaskRunnerCheck>();
  tasks = new Map<string, AgentTask>();
  runs = new Map<string, AgentTaskRun>();
  messages = new Map<string, AgentTaskMessage[]>();
  comments = new Map<string, AgentTaskComment[]>();
  questions = new Map<string, AgentTaskQuestion[]>();
  queuedFollowUps = new Map<string, AgentTaskQueuedFollowUp[]>();
  private runnerCounter = 0;
  private readonly sourceFolders = new Map<string, TaskSourceFolders>();

  async listTaskSourceFolders(projectId: string): Promise<TaskSourceFolders[]> {
    return [...this.sourceFolders.entries()]
      .filter(([key]) => key.startsWith(`${projectId}\u0000`))
      .map(([, binding]) => binding);
  }

  async setTaskSourceFolders(
    projectId: string,
    deviceId: string,
    folders: TaskSourceFolder[],
  ): Promise<TaskSourceFolders> {
    const binding = { device_id: deviceId, folders };
    this.sourceFolders.set(`${projectId}\u0000${deviceId}`, binding);
    return binding;
  }

  async registerRunner(input: RegisterTaskRunnerInput): Promise<TaskRunner> {
    const existing = [...this.runners.values()].find(
      (runner) =>
        runner.organization_id === input.organizationId &&
        runner.device_id === input.deviceId &&
        runner.agent === input.agent,
    );
    if (existing) {
      const updated: TaskRunner = {
        ...existing,
        device_name: input.deviceName,
        agent_version: input.agentVersion,
        status: 'online',
        capabilities: input.capabilities,
        credential_key_id: input.credentialKeyId,
        agent_credential_key_id: input.agentCredentialKeyId,
        disconnected_at: null,
        last_seen_at: input.now,
        updated_at: input.now,
      };
      this.runners.set(updated.id, updated);
      return updated;
    }
    this.runnerCounter += 1;
    const runner: TaskRunner = {
      id: this.runnerCounter === 1 ? createTaskRunnerId() : `atrt_test_${this.runnerCounter}`,
      organization_id: input.organizationId,
      device_id: input.deviceId,
      device_name: input.deviceName,
      agent: input.agent,
      agent_version: input.agentVersion,
      status: 'online',
      capabilities: input.capabilities,
      accepting_tasks: true,
      launch_profile: { command: null, arguments: [] },
      credential_key_id: input.credentialKeyId,
      agent_credential_key_id: input.agentCredentialKeyId,
      disconnected_at: null,
      max_concurrent_tasks: 1,
      wake_seq: 0,
      last_seen_at: input.now,
      created_at: input.now,
      updated_at: input.now,
    };
    this.runners.set(runner.id, runner);
    return runner;
  }

  async heartbeatRunner(
    organizationId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerHeartbeatResult | null> {
    const runner = await this.getRunner(organizationId, runnerId);
    if (!runner || runner.disconnected_at !== null) return null;
    const updated: TaskRunner = { ...runner, status: 'online', last_seen_at: now, updated_at: now };
    this.runners.set(updated.id, updated);
    const cancelRunIds = [...this.runs.values()]
      .filter(
        (run) =>
          this.projectOrganization(run.project_id) === organizationId &&
          run.runner_id === runnerId &&
          run.cancel_requested_at !== null &&
          (run.status === 'dispatched' || run.status === 'running'),
      )
      .map((run) => run.id);
    const pending = [...this.checks.values()]
      .filter((check) => check.runner_id === runnerId && check.status === 'pending')
      .sort(
        (left, right) => right.created_at - left.created_at || right.id.localeCompare(left.id),
      )[0];
    let check: TaskRunnerCheck | null = null;
    if (pending) {
      check = { ...pending, status: 'running', updated_at: now };
      this.checks.set(check.id, check);
    }
    return { runner: updated, cancelRunIds, check };
  }

  async markRunnerOffline(organizationId: string, runnerId: string, now: number): Promise<void> {
    const runner = await this.getRunner(organizationId, runnerId);
    if (!runner) return;
    this.runners.set(runnerId, { ...runner, status: 'offline', updated_at: now });
  }

  async getRunner(organizationId: string, runnerId: string): Promise<TaskRunner | null> {
    const runner = this.runners.get(runnerId);
    return runner && runner.organization_id === organizationId ? runner : null;
  }

  async listRunners(organizationId: string): Promise<TaskRunner[]> {
    return [...this.runners.values()].filter(
      (runner) => runner.organization_id === organizationId && runner.disconnected_at === null,
    );
  }

  async updateRunnerAcceptingTasks(
    organizationId: string,
    runnerId: string,
    acceptingTasks: boolean,
    now: number,
  ): Promise<TaskRunner | null> {
    const runner = await this.getRunner(organizationId, runnerId);
    if (!runner || runner.disconnected_at !== null) return null;
    const updated = { ...runner, accepting_tasks: acceptingTasks, updated_at: now };
    this.runners.set(runnerId, updated);
    return updated;
  }

  async updateRunnerLaunchProfile(
    organizationId: string,
    runnerId: string,
    launchProfile: TaskRunnerLaunchProfile,
    now: number,
  ): Promise<TaskRunner | null> {
    const runner = await this.getRunner(organizationId, runnerId);
    if (!runner || runner.disconnected_at !== null) return null;
    const updated = { ...runner, launch_profile: launchProfile, updated_at: now };
    this.runners.set(runnerId, updated);
    return updated;
  }

  async disconnectRunnersForDevice(
    organizationId: string,
    deviceId: string,
    now: number,
  ): Promise<DisconnectTaskRunnersResult> {
    const newlyDisconnected: TaskRunner[] = [];
    const runners = [...this.runners.values()].filter(
      (runner) => runner.organization_id === organizationId && runner.device_id === deviceId,
    );
    for (const runner of runners) {
      if (runner.disconnected_at !== null) continue;
      const updated = {
        ...runner,
        status: 'offline' as const,
        disconnected_at: now,
        updated_at: now,
      };
      this.runners.set(runner.id, updated);
      newlyDisconnected.push(updated);
    }
    return {
      newlyDisconnected,
      runners: runners.map((runner) => this.runners.get(runner.id)!),
    };
  }

  async requestRunnerCheck(
    organizationId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerCheck | null> {
    const runner = await this.getRunner(organizationId, runnerId);
    if (!runner || runner.disconnected_at !== null) return null;
    const reusable = [...this.checks.values()]
      .filter((check) => check.runner_id === runnerId)
      .sort((left, right) => right.created_at - left.created_at || right.id.localeCompare(left.id))
      .find((check) => canReuseTaskRunnerCheck(check, now));
    if (reusable) return reusable;
    const check: TaskRunnerCheck = {
      id: createTaskRunnerCheckId(),
      organization_id: organizationId,
      runner_id: runnerId,
      status: 'pending',
      result: null,
      error: null,
      created_at: now,
      updated_at: now,
      completed_at: null,
    };
    this.checks.set(check.id, check);
    return check;
  }

  async finishRunnerCheck(input: FinishTaskRunnerCheckInput): Promise<TaskRunnerCheck | null> {
    const current = this.checks.get(input.checkId);
    if (
      !current ||
      current.organization_id !== input.organizationId ||
      current.runner_id !== input.runnerId ||
      current.status !== 'running'
    )
      return null;
    const check: TaskRunnerCheck = {
      ...current,
      status: input.result ? 'completed' : 'failed',
      result: input.result,
      error: input.error,
      updated_at: input.now,
      completed_at: input.now,
    };
    this.checks.set(check.id, check);
    return check;
  }

  async listLatestRunnerChecks(
    organizationId: string,
    runnerIds: readonly string[],
  ): Promise<TaskRunnerCheck[]> {
    const wanted = new Set(runnerIds);
    const latest = new Map<string, TaskRunnerCheck>();
    for (const check of this.checks.values()) {
      if (check.organization_id !== organizationId || !wanted.has(check.runner_id)) continue;
      const current = latest.get(check.runner_id);
      if (
        !current ||
        check.created_at > current.created_at ||
        (check.created_at === current.created_at && check.id > current.id)
      )
        latest.set(check.runner_id, check);
    }
    return [...latest.values()];
  }

  async getRunnerForProject(projectId: string, runnerId: string): Promise<TaskRunner | null> {
    const organizationId = this.projectOrganization(projectId);
    if (!organizationId) return null;
    return this.getRunner(organizationId, runnerId);
  }

  async listRunnersForProject(projectId: string): Promise<TaskRunner[]> {
    const organizationId = this.projectOrganization(projectId);
    if (!organizationId) return [];
    return (await this.listRunners(organizationId)).filter((runner) => runner.accepting_tasks);
  }

  async reconcileOrganizationTasks(organizationId: string, now: number): Promise<void> {
    for (const projectId of Object.keys(PROJECT_ORGANIZATION)) {
      if (PROJECT_ORGANIZATION[projectId] === organizationId) {
        await this.reconcileProjectTasks(projectId, now);
      }
    }
  }

  private projectOrganization(projectId: string): string | null {
    return PROJECT_ORGANIZATION[projectId] ?? null;
  }

  async reconcileProjectTasks(projectId: string, now: number): Promise<void> {
    for (const run of [...this.runs.values()]) {
      if (run.project_id !== projectId) continue;
      if (
        run.status === 'dispatched' &&
        run.lease_expires_at !== null &&
        run.lease_expires_at <= now
      ) {
        const reclaimed = reclaimExpiredAgentTaskRun(run, now);
        if (reclaimed) {
          this.runs.set(run.id, reclaimed);
          this.moveStage(
            run.task_id,
            reclaimed.status === 'failed' ? 'needs_input' : 'queued',
            now,
          );
        }
        continue;
      }
      if (run.status !== 'dispatched' && run.status !== 'running') continue;
      if (
        run.cancel_requested_at !== null &&
        run.cancel_requested_at <= now - AGENT_TASK_CANCEL_ACK_TIMEOUT_MS
      ) {
        this.runs.set(run.id, applyAgentTaskRunCancelAck(run, now));
        this.moveStage(run.task_id, 'canceled', now);
        continue;
      }
      if (run.cancel_requested_at !== null) continue;
      const runner = this.runners.get(run.runner_id);
      if (runner && isTaskRunnerOnline(runner, now)) continue;
      if (runner && runner.last_seen_at > now - AGENT_TASK_RUNNER_OFFLINE_GRACE_MS) continue;
      this.runs.set(
        run.id,
        applyAgentTaskRunFailure(
          run,
          now,
          'runner_lost',
          'The runner stopped reporting before the task finished.',
        ),
      );
      this.moveStage(run.task_id, 'needs_input', now);
    }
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
    const run = this.newRun({
      projectId: input.projectId,
      taskId: task.id,
      runnerId: input.runnerId,
      agent: input.agent,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      prompt: input.prompt,
      resumeAgentSessionId: null,
      now: input.now,
    });
    this.tasks.set(task.id, task);
    this.runs.set(run.id, run);
    await this.bumpWake(input.projectId, input.runnerId, input.now);
    return { task, run };
  }

  async getTask(projectId: string, taskId: string): Promise<AgentTask | null> {
    const task = this.tasks.get(taskId);
    return task && task.project_id === projectId ? task : null;
  }

  async listTasks(projectId: string, options: AgentTaskListOptions = {}): Promise<AgentTask[]> {
    return (await this.listTaskPage(projectId, options)).tasks;
  }

  async listTaskPage(
    projectId: string,
    options: AgentTaskListOptions = {},
  ): Promise<{ tasks: AgentTask[]; nextCursor: string | null }> {
    const limit = options.limit ?? 50;
    const query = options.query?.trim().toLowerCase() ?? '';
    const matchesQuery = (task: AgentTask): boolean => {
      if (!query) return true;
      if (task.prompt.toLowerCase().includes(query)) return true;
      const comments = this.comments.get(task.id) ?? [];
      if (comments.some((comment) => comment.body.toLowerCase().includes(query))) return true;
      const questions = this.questions.get(task.id) ?? [];
      return questions.some(
        (question) =>
          question.text.toLowerCase().includes(query) ||
          (question.answer ?? '').toLowerCase().includes(query),
      );
    };
    const cursor = options.cursor ? decodeAgentTaskListCursor(options.cursor) : null;
    const sorted = [...this.tasks.values()]
      .filter(
        (task) =>
          task.project_id === projectId &&
          (!options.stages || options.stages.includes(task.stage)) &&
          (!options.createdByUserId ||
            (task.created_by_type === 'user' && task.created_by_id === options.createdByUserId)) &&
          matchesQuery(task),
      )
      .sort((left, right) => {
        const rank = agentTaskListRank(left.stage) - agentTaskListRank(right.stage);
        if (rank !== 0) return rank;
        if (right.updated_at !== left.updated_at) return right.updated_at - left.updated_at;
        return right.id.localeCompare(left.id);
      })
      .filter((task) => {
        if (!cursor) return true;
        const rank = agentTaskListRank(task.stage);
        if (rank !== cursor.rank) return rank > cursor.rank;
        if (task.updated_at !== cursor.updatedAt) return task.updated_at < cursor.updatedAt;
        return task.id < cursor.id;
      });
    const page = sorted.slice(0, limit);
    const hasMore = sorted.length > limit;
    const last = page[page.length - 1];
    return {
      tasks: page,
      nextCursor:
        hasMore && last
          ? encodeAgentTaskListCursor({
              rank: agentTaskListRank(last.stage),
              updatedAt: last.updated_at,
              id: last.id,
            })
          : null,
    };
  }

  async listTasksByIds(projectId: string, taskIds: readonly string[]): Promise<AgentTask[]> {
    const wanted = new Set(taskIds);
    return [...this.tasks.values()].filter(
      (task) => task.project_id === projectId && wanted.has(task.id),
    );
  }

  async listLatestRuns(projectId: string, taskIds: readonly string[]): Promise<AgentTaskRun[]> {
    const wanted = new Set(taskIds);
    const latest = new Map<string, AgentTaskRun>();
    for (const run of this.runs.values()) {
      if (run.project_id !== projectId || !wanted.has(run.task_id)) continue;
      const current = latest.get(run.task_id);
      if (
        !current ||
        run.created_at > current.created_at ||
        (run.created_at === current.created_at && run.id > current.id)
      ) {
        latest.set(run.task_id, run);
      }
    }
    return [...latest.values()];
  }

  async listOpenQuestions(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AgentTaskQuestion[]> {
    const wanted = new Set(taskIds);
    const open: AgentTaskQuestion[] = [];
    for (const taskId of wanted) {
      const question = (this.questions.get(taskId) ?? [])
        .filter((entry) => entry.status === 'open')
        .sort((left, right) => right.asked_at - left.asked_at)[0];
      if (question) open.push(question);
    }
    return open.filter((question) => this.tasks.get(question.task_id)?.project_id === projectId);
  }

  async listRuns(projectId: string, taskId: string): Promise<AgentTaskRun[]> {
    return [...this.runs.values()]
      .filter((run) => run.project_id === projectId && run.task_id === taskId)
      .sort((left, right) => left.created_at - right.created_at || left.id.localeCompare(right.id));
  }

  async getRun(projectId: string, runId: string): Promise<AgentTaskRun | null> {
    const run = this.runs.get(runId);
    return run && run.project_id === projectId ? run : null;
  }

  async listComments(projectId: string, taskId: string): Promise<AgentTaskComment[]> {
    if (!(await this.getTask(projectId, taskId))) return [];
    return [...(this.comments.get(taskId) ?? [])];
  }

  async listQuestions(projectId: string, taskId: string): Promise<AgentTaskQuestion[]> {
    if (!(await this.getTask(projectId, taskId))) return [];
    return [...(this.questions.get(taskId) ?? [])];
  }

  async listQueuedFollowUps(projectId: string, taskId: string): Promise<AgentTaskQueuedFollowUp[]> {
    if (!(await this.getTask(projectId, taskId))) return [];
    return [...(this.queuedFollowUps.get(taskId) ?? [])].sort(
      (left, right) => left.created_at - right.created_at || left.id.localeCompare(right.id),
    );
  }

  async listQueuedFollowUpsForTasks(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<AgentTaskQueuedFollowUp[]> {
    const result: AgentTaskQueuedFollowUp[] = [];
    for (const taskId of taskIds) {
      const task = await this.getTask(projectId, taskId);
      if (!task) continue;
      result.push(...(this.queuedFollowUps.get(taskId) ?? []));
    }
    return result.sort(
      (left, right) => left.created_at - right.created_at || left.id.localeCompare(right.id),
    );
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
    this.queuedFollowUps.set(input.taskId, [
      ...(this.queuedFollowUps.get(input.taskId) ?? []),
      followUp,
    ]);
    this.tasks.set(task.id, { ...task, updated_at: input.now });
    return followUp;
  }

  async updateQueuedFollowUp(
    input: UpdateAgentTaskQueuedFollowUpInput,
  ): Promise<AgentTaskQueuedFollowUp | null> {
    const list = this.queuedFollowUps.get(input.taskId) ?? [];
    const existing = list.find((item) => item.id === input.followUpId);
    if (!existing) return null;
    const updated: AgentTaskQueuedFollowUp = {
      ...existing,
      body: input.body,
      updated_at: input.now,
    };
    this.queuedFollowUps.set(
      input.taskId,
      list.map((item) => (item.id === updated.id ? updated : item)),
    );
    return updated;
  }

  async removeQueuedFollowUp(
    projectId: string,
    taskId: string,
    followUpId: string,
  ): Promise<boolean> {
    if (!(await this.getTask(projectId, taskId))) return false;
    const list = this.queuedFollowUps.get(taskId) ?? [];
    const next = list.filter((item) => item.id !== followUpId);
    if (next.length === list.length) return false;
    this.queuedFollowUps.set(taskId, next);
    return true;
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
    this.comments.set(input.taskId, [...(this.comments.get(input.taskId) ?? []), comment]);
    this.tasks.set(task.id, { ...task, updated_at: input.now });
    return comment;
  }

  async acceptTask(
    input: AcceptAgentTaskInput,
  ): Promise<{ task: AgentTask; comment: AgentTaskComment | null } | null> {
    const task = await this.getTask(input.projectId, input.taskId);
    if (!task) return null;
    if ((this.queuedFollowUps.get(input.taskId) ?? []).length > 0) return null;
    const next = applyAgentTaskAccepted(task, input.actorType, input.actorId, input.now);
    if (!next) return null;
    this.tasks.set(next.id, next);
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
      this.comments.set(input.taskId, [...(this.comments.get(input.taskId) ?? []), comment]);
    }
    return { task: next, comment };
  }

  async enqueueRun(
    input: EnqueueAgentTaskRunInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment | null } | null> {
    const task = await this.getTask(input.projectId, input.taskId);
    if (!task || task.stage !== input.expectedStage) return null;
    const next = applyAgentTaskEnqueued(task, input.now);
    this.tasks.set(next.id, next);
    let comment: AgentTaskComment | null = null;
    if (input.comment) {
      comment = {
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
      this.comments.set(input.taskId, [...(this.comments.get(input.taskId) ?? []), comment]);
    }
    const run = this.newRun({
      projectId: input.projectId,
      taskId: input.taskId,
      runnerId: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoningEffort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resumeAgentSessionId: input.run.resumeAgentSessionId,
      now: input.now,
    });
    this.runs.set(run.id, run);
    await this.bumpWake(input.projectId, input.run.runnerId, input.now);
    return { task: next, run, comment };
  }

  async enqueueQueuedFollowUp(
    input: EnqueueQueuedFollowUpInput,
  ): Promise<{ task: AgentTask; run: AgentTaskRun; comment: AgentTaskComment } | null> {
    const task = await this.getTask(input.projectId, input.taskId);
    if (!task || task.stage !== input.expectedStage) return null;
    const list = this.queuedFollowUps.get(input.taskId) ?? [];
    if (!list.some((item) => item.id === input.followUpId)) return null;
    const next = applyAgentTaskEnqueued(task, input.now);
    this.tasks.set(next.id, next);
    this.queuedFollowUps.set(
      input.taskId,
      list.filter((item) => item.id !== input.followUpId),
    );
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
    this.comments.set(input.taskId, [...(this.comments.get(input.taskId) ?? []), comment]);
    const run = this.newRun({
      projectId: input.projectId,
      taskId: input.taskId,
      runnerId: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoningEffort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resumeAgentSessionId: input.run.resumeAgentSessionId,
      now: input.now,
    });
    this.runs.set(run.id, run);
    await this.bumpWake(input.projectId, input.run.runnerId, input.now);
    return { task: next, run, comment };
  }

  async answerQuestion(
    input: AnswerAgentTaskQuestionInput,
  ): Promise<{ task: AgentTask; question: AgentTaskQuestion; run: AgentTaskRun } | null> {
    const task = await this.getTask(input.projectId, input.taskId);
    if (!task || task.stage !== 'needs_input') return null;
    const question = (this.questions.get(input.taskId) ?? []).find(
      (entry) => entry.id === input.questionId && entry.status === 'open',
    );
    if (!question) return null;
    const answered: AgentTaskQuestion = {
      ...question,
      status: 'answered',
      answer: input.answer,
      answer_attachments: input.attachments ?? [],
      answered_by_type: input.answeredByType,
      answered_by_id: input.answeredById,
      answered_at: input.now,
    };
    this.questions.set(
      input.taskId,
      (this.questions.get(input.taskId) ?? []).map((entry) =>
        entry.id === answered.id ? answered : entry,
      ),
    );
    const next = applyAgentTaskEnqueued(task, input.now);
    this.tasks.set(next.id, next);
    const run = this.newRun({
      projectId: input.projectId,
      taskId: input.taskId,
      runnerId: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoningEffort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resumeAgentSessionId: input.run.resumeAgentSessionId,
      now: input.now,
    });
    this.runs.set(run.id, run);
    await this.bumpWake(input.projectId, input.run.runnerId, input.now);
    return { task: next, question: answered, run };
  }

  async updateQuestionAnswer(
    input: UpdateAgentTaskQuestionAnswerInput,
  ): Promise<AgentTaskQuestion | null> {
    const question = (this.questions.get(input.taskId) ?? []).find(
      (entry) => entry.id === input.questionId && entry.status !== 'withdrawn',
    );
    if (!question) return null;
    const updated: AgentTaskQuestion = {
      ...question,
      status: 'answered',
      answer: input.answer,
      answered_by_type: input.answeredByType,
      answered_by_id: input.answeredById,
      answered_at: input.answeredAt,
    };
    this.questions.set(
      input.taskId,
      (this.questions.get(input.taskId) ?? []).map((entry) =>
        entry.id === updated.id ? updated : entry,
      ),
    );
    return updated;
  }

  async claimNextRun(input: ClaimNextAgentTaskRunInput): Promise<AgentTaskRunClaim | null> {
    const runner = await this.getRunner(input.organizationId, input.runnerId);
    if (!runner || !runner.accepting_tasks || runner.disconnected_at !== null) return null;
    const inOrganization = (run: AgentTaskRun) =>
      this.projectOrganization(run.project_id) === input.organizationId;
    for (const run of [...this.runs.values()]) {
      if (inOrganization(run) && run.runner_id === input.runnerId && run.status === 'dispatched') {
        const reclaimed = reclaimExpiredAgentTaskRun(run, input.now);
        if (reclaimed) {
          this.runs.set(run.id, reclaimed);
          if (reclaimed.status === 'failed')
            this.moveStage(reclaimed.task_id, 'needs_input', input.now);
        }
      }
    }
    if (input.heldRunIds !== undefined) {
      const held = new Set(input.heldRunIds);
      for (const run of [...this.runs.values()]) {
        if (
          inOrganization(run) &&
          run.runner_id === input.runnerId &&
          run.status === 'dispatched' &&
          run.dispatched_at !== null &&
          run.dispatched_at <= input.now - 5_000 &&
          !held.has(run.id)
        ) {
          this.runs.set(run.id, {
            ...run,
            status: 'queued',
            lease_expires_at: null,
            dispatched_at: null,
            updated_at: input.now,
          });
        }
      }
    }
    if (!isTaskRunnerOnline(runner, input.now)) return null;
    const active = [...this.runs.values()].filter(
      (run) =>
        inOrganization(run) &&
        run.runner_id === input.runnerId &&
        (run.status === 'dispatched' || run.status === 'running'),
    );
    if (active.length >= runner.max_concurrent_tasks) return null;
    const candidate = [...this.runs.values()]
      .filter((run) => {
        if (!inOrganization(run) || run.runner_id !== input.runnerId) return false;
        if (run.status !== 'queued') return false;
        const task = this.tasks.get(run.task_id);
        return Boolean(task) && !isAgentTaskClosed(task!.stage);
      })
      .sort(
        (left, right) => left.created_at - right.created_at || left.id.localeCompare(right.id),
      )[0];
    if (!candidate) return null;
    const claimed = applyAgentTaskRunClaim(candidate, input.now, input.leaseMs);
    this.runs.set(claimed.id, claimed);
    this.moveStage(claimed.task_id, 'working', input.now);
    const task = this.tasks.get(claimed.task_id)!;
    return {
      ...claimed,
      launch_profile: {
        command: runner.launch_profile.command,
        arguments: [...runner.launch_profile.arguments],
      },
      context_refs: task.context_refs,
      source_folders: task.source_folders,
      attachments: [
        ...(this.tasks.get(claimed.task_id)?.attachments ?? []),
        ...(this.comments.get(claimed.task_id) ?? []).flatMap((comment) => comment.attachments),
        ...(this.questions.get(claimed.task_id) ?? []).flatMap(
          (question) => question.answer_attachments,
        ),
      ],
    };
  }

  async markRunRunning(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    now: number,
  ): Promise<AgentTaskRun | null> {
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId || run.attempts !== attempt) return null;
    if (run.status === 'running') return run;
    if (run.status !== 'dispatched') return null;
    const next = applyAgentTaskRunStart(run, now);
    this.runs.set(next.id, next);
    this.moveStage(next.task_id, 'working', now);
    return next;
  }

  async appendMessages(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    messages: readonly AppendAgentTaskMessageInput[],
  ): Promise<number> {
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId || run.attempts !== attempt) return 0;
    if (run.status !== 'dispatched' && run.status !== 'running') return 0;
    const existing = this.messages.get(runId) ?? [];
    const seen = new Set(existing.map((message) => message.seq));
    let inserted = 0;
    for (const message of messages) {
      if (seen.has(message.seq)) continue;
      seen.add(message.seq);
      existing.push({
        id: createAgentTaskMessageId(),
        task_id: run.task_id,
        run_id: runId,
        seq: message.seq,
        kind: message.kind,
        payload: message.payload,
        created_at: message.now,
      });
      inserted += 1;
    }
    this.messages.set(runId, existing);
    let reportedAgentSessionId: string | null = null;
    for (const message of messages) {
      const value = message.payload['agent_session_id'];
      if (typeof value === 'string' && value.trim()) reportedAgentSessionId = value.trim();
    }
    if (reportedAgentSessionId && reportedAgentSessionId !== run.agent_session_id) {
      this.runs.set(runId, { ...run, agent_session_id: reportedAgentSessionId });
    }
    return inserted;
  }

  async listMessages(
    projectId: string,
    runId: string,
    options: { afterSeq?: number; limit?: number } = {},
  ): Promise<AgentTaskMessage[]> {
    const run = await this.getRun(projectId, runId);
    if (!run) return [];
    return (this.messages.get(runId) ?? [])
      .filter((message) => message.seq > (options.afterSeq ?? 0))
      .sort((left, right) => left.seq - right.seq)
      .slice(0, options.limit ?? 500);
  }

  async listTaskMessages(
    projectId: string,
    taskId: string,
    options: { limit?: number; kinds?: readonly AgentTaskMessageKind[] } = {},
  ): Promise<AgentTaskMessage[]> {
    const runs = await this.listRuns(projectId, taskId);
    const all: AgentTaskMessage[] = [];
    for (const run of runs) {
      const messages = [...(this.messages.get(run.id) ?? [])].sort(
        (left, right) => left.seq - right.seq,
      );
      all.push(...messages);
    }
    const limit = options.limit ?? 500;
    return all
      .filter((message) => !options.kinds || options.kinds.includes(message.kind))
      .slice(-limit);
  }

  async completeRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    result: Record<string, unknown>,
    now: number,
  ): Promise<AgentTaskRun | null> {
    return this.settle(projectId, runnerId, runId, {
      attempt,
      run: (run) => applyAgentTaskRunComplete(run, now, result),
      taskStage: 'review',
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
    return this.settle(projectId, runnerId, runId, {
      attempt,
      run: (run) => applyAgentTaskRunFailure(run, now, failureReason, errorMessage, checkpoint),
      taskStage: 'needs_input',
      now,
    });
  }

  async askRunQuestion(
    input: AskAgentTaskQuestionInput,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTask } | null> {
    const run = await this.getRun(input.projectId, input.runId);
    if (!run || run.runner_id !== input.runnerId || run.attempts !== input.attempt) return null;
    if (!isAgentTaskActiveRunStatus(run.status)) return null;
    const task = await this.getTask(input.projectId, run.task_id);
    if (!task) return null;
    const nextRun = applyAgentTaskRunComplete(run, input.now, input.result);
    this.runs.set(nextRun.id, nextRun);
    const questions = this.questions.get(run.task_id) ?? [];
    this.questions.set(
      run.task_id,
      questions.map((question) =>
        question.status === 'open' ? { ...question, status: 'withdrawn' as const } : question,
      ),
    );
    const question: AgentTaskQuestion = {
      id: createAgentTaskQuestionId(),
      task_id: run.task_id,
      run_id: run.id,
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
    this.questions.set(run.task_id, [...(this.questions.get(run.task_id) ?? []), question]);
    const nextTask = applyAgentTaskQuestionAsked(task, input.now);
    this.tasks.set(nextTask.id, nextTask);
    return { run: nextRun, question, task: nextTask };
  }

  async cancelRunAck(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    now: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun | null> {
    return this.settle(projectId, runnerId, runId, {
      attempt,
      run: (run) => applyAgentTaskRunCancelAck(run, now, checkpoint),
      taskStage: 'canceled',
      now,
    });
  }

  async requestTaskCancel(
    projectId: string,
    taskId: string,
    now: number,
  ): Promise<{ task: AgentTask; run: AgentTaskRun | null } | null> {
    const task = await this.getTask(projectId, taskId);
    if (!task) return null;
    if (isAgentTaskClosed(task.stage)) return { task, run: null };
    const runs = await this.listRuns(projectId, taskId);
    const active = runs.find((run) => isAgentTaskActiveRunStatus(run.status));
    if (active) {
      const runner = this.runners.get(active.runner_id);
      if (runner && isTaskRunnerOnline(runner, now)) {
        const next = applyAgentTaskRunCancelRequest(active, now);
        this.runs.set(next.id, next);
        this.queuedFollowUps.delete(taskId);
        return { task, run: next };
      }
      const cancelled = applyAgentTaskRunCancelAck(active, now);
      this.runs.set(cancelled.id, cancelled);
      this.queuedFollowUps.delete(taskId);
      const nextTask = { ...task, stage: 'canceled' as const, updated_at: now };
      this.tasks.set(nextTask.id, nextTask);
      return { task: nextTask, run: cancelled };
    }
    const queued = runs.find((run) => run.status === 'queued');
    let cancelledRun: AgentTaskRun | null = null;
    if (queued) {
      cancelledRun = applyAgentTaskRunCancelRequest(queued, now);
      this.runs.set(cancelledRun.id, cancelledRun);
    }
    this.withdrawOpenQuestions(taskId);
    this.queuedFollowUps.delete(taskId);
    const nextTask = applyAgentTaskCanceled(task, now);
    this.tasks.set(nextTask.id, nextTask);
    return { task: nextTask, run: cancelledRun };
  }

  private newRun(input: {
    projectId: string;
    taskId: string;
    runnerId: string;
    agent: string;
    model: string | null;
    reasoningEffort: string | null;
    prompt: string;
    resumeAgentSessionId: string | null;
    now: number;
  }): AgentTaskRun {
    return {
      id: createAgentTaskRunId(),
      project_id: input.projectId,
      task_id: input.taskId,
      runner_id: input.runnerId,
      agent: input.agent,
      model: input.model,
      reasoning_effort: input.reasoningEffort,
      prompt: input.prompt,
      resume_agent_session_id: input.resumeAgentSessionId,
      agent_session_id: null,
      status: 'queued',
      attempts: 0,
      max_attempts: 3,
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
  }

  private async bumpWake(projectId: string, runnerId: string, now: number): Promise<void> {
    const runner = await this.getRunnerForProject(projectId, runnerId);
    if (!runner) return;
    this.runners.set(runner.id, { ...runner, wake_seq: runner.wake_seq + 1, updated_at: now });
  }

  private moveStage(taskId: string, stage: AgentTask['stage'], now: number): void {
    const task = this.tasks.get(taskId);
    if (!task || isAgentTaskClosed(task.stage)) return;
    this.tasks.set(taskId, { ...task, stage, updated_at: now });
  }

  private withdrawOpenQuestions(taskId: string): void {
    this.questions.set(
      taskId,
      (this.questions.get(taskId) ?? []).map((question) =>
        question.status === 'open' ? { ...question, status: 'withdrawn' as const } : question,
      ),
    );
  }

  private async settle(
    projectId: string,
    runnerId: string,
    runId: string,
    transition: {
      attempt?: number;
      run: (run: AgentTaskRun) => AgentTaskRun;
      taskStage: AgentTask['stage'];
      now: number;
    },
  ): Promise<AgentTaskRun | null> {
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId) return null;
    if (transition.attempt !== undefined && run.attempts !== transition.attempt) return null;
    if (isAgentTaskTerminalRunStatus(run.status)) return run;
    if (!isAgentTaskActiveRunStatus(run.status)) return null;
    const next = transition.run(run);
    this.runs.set(next.id, next);
    this.moveStage(next.task_id, transition.taskStage, transition.now);
    if (transition.taskStage === 'canceled') this.queuedFollowUps.delete(next.task_id);
    return next;
  }
}

function resolverFor(capabilities: readonly string[], organizationId = ORG): AuthResolver {
  return {
    async resolve(_request, requestedProjectId): Promise<RequestContext> {
      const projectId = requestedProjectId ?? PROJECT;
      if (PROJECT_ORGANIZATION[projectId] !== organizationId) {
        throw new ForbiddenError('project is not in this API key organization');
      }
      return {
        organizationId,
        projectId,
        actor: {
          type: 'api_key',
          apiKeyId: 'key-test',
          apiKeyCapabilities: capabilities,
          apiKeyScope: { type: 'organization', orgId: organizationId },
          accessState: 'active',
        },
      };
    },
    async resolveOrganization(): Promise<OrganizationRequestContext> {
      return {
        organizationId,
        actor: {
          type: 'api_key',
          apiKeyId: 'key-test',
          apiKeyCapabilities: capabilities,
          apiKeyScope: { type: 'organization', orgId: organizationId },
          accessState: 'active',
        },
      };
    },
  };
}

async function createApp(
  store: MemoryAgentTaskStore,
  capabilities = runCapabilities,
  blobStore?: BlobStore,
) {
  await store.setTaskSourceFolders(PROJECT, 'device-1', SOURCE_FOLDERS);
  return createTaskRoutes({
    authResolver: resolverFor(capabilities),
    store,
    ...(blobStore ? { blobStore } : {}),
    now: () => 10_000,
    sleep: async () => undefined,
  });
}

function memoryBlobStore(): { blobs: Map<string, string | Uint8Array>; store: BlobStore } {
  const blobs = new Map<string, string | Uint8Array>();
  return {
    blobs,
    store: {
      async put(input) {
        blobs.set(input.key, input.body);
        return {
          key: input.key,
          sizeBytes:
            typeof input.body === 'string'
              ? new TextEncoder().encode(input.body).byteLength
              : input.body.byteLength,
          contentHash: 'test-content-hash',
        };
      },
      async get(key) {
        return blobs.get(key) ?? null;
      },
      async delete(key) {
        blobs.delete(key);
      },
    },
  };
}

function userResolverFor(role: MembershipRole): AuthResolver {
  return {
    async resolve() {
      return {
        organizationId: 'test-org',
        projectId: PROJECT,
        actor: {
          type: 'user',
          userId: `user-${role.toLowerCase()}`,
          workspace: {
            canCreateOrganizations: false,
            organizations: [{ id: 'test-org', role, projects: [{ id: PROJECT, role }] }],
          },
        },
      };
    },
  };
}

function organizationSessionServices(role: MembershipRole, projectApiKeys?: ProjectApiKeyService) {
  return {
    sessionUserResolver: {
      resolve: async () =>
        ({
          id: 'user-1',
          email: 'member@example.com',
          canCreateOrganizations: false,
          organizations: [{ id: ORG, name: 'Test', role, kind: 'standard', projects: [] }],
        }) as SessionUser,
    },
    ...(projectApiKeys ? { projectApiKeys } : {}),
  };
}

function projectApiKeysForDisconnect(
  revokeAgentDevice: ProjectApiKeyStore['revokeAgentDevice'] = vi.fn(async () => null),
) {
  const store: ProjectApiKeyStore = {
    list: vi.fn(),
    create: vi.fn(),
    rename: vi.fn(),
    revoke: vi.fn(),
    listDeviceAgentConnections: vi.fn(),
    revokeAgentDevice,
    replaceDeviceAgentConnections: vi.fn(),
  };
  return { service: new ProjectApiKeyService({ apiKeyStore: store }), store };
}

async function registerRunner(
  app: ReturnType<typeof createTaskRoutes>,
  extraCapabilities: Record<string, unknown> = {},
  identity: {
    device_id?: string;
    agent?: string;
    agent_credential_key_id?: string | null;
  } = {},
) {
  const response = await app.request(`/v1/runners/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      device_id: 'device-1',
      device_name: 'macbook',
      agent: 'claude',
      agent_version: '1.0.0',
      agent_credential_key_id: null,
      ...identity,
      capabilities: {
        models: [{ id: 'sonnet', label: 'Sonnet', reasoning_efforts: ['low', 'high'] }],
        model_discovery: { source: 'probe', reason: null },
        ...extraCapabilities,
      },
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { runner: TaskRunner };
}

const json = (method: string, body: unknown) => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const runPost = (body: Record<string, unknown> = {}, attempt = 1) =>
  json('POST', { attempt, ...body });

async function createTask(
  app: ReturnType<typeof createTaskRoutes>,
  runnerId: string,
  prompt: string,
  extra: Record<string, unknown> = {},
) {
  const response = await app.request(
    `${BASE}/tasks`,
    json('POST', { runner_id: runnerId, prompt, ...extra }),
  );
  expect(response.status).toBe(201);
  return (await response.json()) as { task: AgentTask & { latest_run: AgentTaskRun | null } };
}

async function claimRun(app: ReturnType<typeof createTaskRoutes>, runnerId: string) {
  const response = await app.request(
    `/v1/runners/${runnerId}/runs/claim`,
    json('POST', { max_runs: 1 }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { runs: AgentTaskRunClaim[]; wake_seq: number };
}

describe('agent task routes', () => {
  it('shares provider settings across projects and restricts edits to organization admins', async () => {
    const store = new MemoryAgentTaskStore();
    const appFor = (role: MembershipRole) =>
      createTaskRoutes({
        store,
        authResolver: userResolverFor(role),
        sessionServices: {
          sessionUserResolver: {
            resolve: async () =>
              ({
                id: 'user-1',
                email: 'member@example.com',
                canCreateOrganizations: false,
                organizations: [{ id: ORG, name: 'Test', role, kind: 'standard', projects: [] }],
              }) as SessionUser,
          },
        },
      });
    const admin = appFor('ADMIN');
    const member = appFor('MEMBER');
    const runnerApi = createTaskRoutes({ store, authResolver: resolverFor(runCapabilities) });
    const { runner } = await registerRunner(runnerApi, {}, { agent: 'codex' });
    const settingsPath = `/v1/organizations/${ORG}/agent-providers`;
    const providerPath = `${settingsPath}/codex`;
    const disable = json('PATCH', { enabled: false });

    expect((await member.request(providerPath, disable)).status).toBe(403);
    expect((await admin.request(providerPath, json('PATCH', { enabled: 'false' }))).status).toBe(
      400,
    );
    expect(
      (await admin.request(`/v1/organizations/${OTHER_ORG}/agent-providers/codex`, disable)).status,
    ).toBe(403);
    expect((await admin.request(providerPath, disable)).status).toBe(204);
    expect(await (await member.request(settingsPath)).json()).toMatchObject({
      disabledProviders: ['codex'],
      runners: [expect.objectContaining({ id: runner.id })],
    });
    for (const base of [BASE, SECOND_BASE]) {
      expect(await (await runnerApi.request(`${base}/runners`)).json()).toEqual({ runners: [] });
      const blocked = await runnerApi.request(
        `${base}/tasks`,
        json('POST', { prompt: 'Fix tests', runner_id: runner.id }),
      );
      expect(blocked.status).toBe(409);
    }

    expect((await admin.request(providerPath, json('PATCH', { enabled: true }))).status).toBe(204);
    expect(await (await runnerApi.request(`${SECOND_BASE}/runners`)).json()).toMatchObject({
      runners: [expect.objectContaining({ id: runner.id })],
    });
  });

  it('updates the current launch settings, returns them with each claim, and pauses dispatch', async () => {
    let now = 10_000;
    const store = new MemoryAgentTaskStore();
    const runnerApi = createTaskRoutes({
      store,
      authResolver: resolverFor(runCapabilities),
      now: () => now,
    });
    const admin = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      sessionServices: organizationSessionServices('ADMIN'),
      now: () => now,
    });
    const member = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      sessionServices: organizationSessionServices('MEMBER'),
      now: () => now,
    });
    const { runner } = await registerRunner(runnerApi, {}, { agent: 'codex' });
    const profilePath = `/v1/organizations/${ORG}/runners/${runner.id}/launch-profile`;
    const runnerPath = `/v1/organizations/${ORG}/runners/${runner.id}`;

    expect(
      (
        await member.request(
          profilePath,
          json('PUT', {
            command: '/opt/codex',
            arguments_text: '--verbose',
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await admin.request(
          profilePath,
          json('PUT', {
            command: '/opt/codex',
            arguments_text: '--model gpt-5',
          }),
        )
      ).status,
    ).toBe(400);
    const saved = await admin.request(
      profilePath,
      json('PUT', {
        command: ' /opt/codex ',
        arguments_text: ' --verbose "two words" ',
      }),
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({
      runner: {
        launch_profile: { command: '/opt/codex', arguments: ['--verbose', 'two words'] },
        latest_check: null,
      },
    });

    const firstTask = await createTask(runnerApi, runner.id, 'First profile');
    const firstClaim = await claimRun(runnerApi, runner.id);
    expect(firstClaim.runs[0]?.task_id).toBe(firstTask.task.id);
    expect(firstClaim.runs[0]?.launch_profile).toEqual({
      command: '/opt/codex',
      arguments: ['--verbose', 'two words'],
    });
    const storedFirstClaim = await store.getRun(PROJECT, firstClaim.runs[0]!.id);
    expect(storedFirstClaim).not.toHaveProperty('launch_profile');

    now += 100;
    await admin.request(profilePath, json('PUT', { command: null, arguments_text: '' }));
    await store.completeRun(PROJECT, runner.id, firstClaim.runs[0]!.id, 1, {}, now);
    const secondTask = await createTask(runnerApi, runner.id, 'Second profile');
    const secondClaim = await claimRun(runnerApi, runner.id);
    expect(secondClaim.runs[0]).toMatchObject({
      task_id: secondTask.task.id,
      launch_profile: { command: null, arguments: [] },
    });
    expect(await store.getRun(PROJECT, secondClaim.runs[0]!.id)).not.toHaveProperty(
      'launch_profile',
    );

    expect(
      (await member.request(runnerPath, json('PATCH', { accepting_tasks: false }))).status,
    ).toBe(403);
    const paused = await admin.request(runnerPath, json('PATCH', { accepting_tasks: false }));
    expect(paused.status).toBe(200);
    expect(await paused.json()).toMatchObject({ runner: { accepting_tasks: false } });
    expect(await (await runnerApi.request(`${BASE}/runners`)).json()).toEqual({ runners: [] });
    expect(
      (
        await runnerApi.request(
          `${BASE}/tasks`,
          json('POST', {
            runner_id: runner.id,
            prompt: 'Paused',
          }),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await runnerApi.request(
          `/v1/runners/${runner.id}/runs/claim`,
          json('POST', {
            max_runs: 1,
          }),
        )
      ).status,
    ).toBe(409);
  });

  it('claims and finishes runner checks, reuses only fresh work, and exposes latest_check', async () => {
    let now = 20_000;
    const store = new MemoryAgentTaskStore();
    const runnerApi = createTaskRoutes({
      store,
      authResolver: resolverFor(runCapabilities),
      now: () => now,
    });
    const admin = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      sessionServices: organizationSessionServices('ADMIN'),
      now: () => now,
    });
    const { runner } = await registerRunner(runnerApi, {}, { agent: 'codex' });
    const checksPath = `/v1/organizations/${ORG}/runners/${runner.id}/checks`;
    const firstResponse = await admin.request(checksPath, json('POST', {}));
    const first = (await firstResponse.json()).check;
    expect(firstResponse.status).toBe(201);
    expect(first).toMatchObject({ status: 'pending' });
    expect(first).not.toHaveProperty('launch_profile');
    const reused = await admin.request(checksPath, json('POST', {}));
    expect((await reused.json()).check.id).toBe(first.id);

    const heartbeat = await runnerApi.request(
      `/v1/runners/${runner.id}/heartbeat`,
      json('POST', {}),
    );
    expect(heartbeat.status).toBe(200);
    expect(await heartbeat.json()).toMatchObject({
      check: { id: first.id, status: 'running' },
      next_heartbeat_ms: 1_000,
    });
    const result = {
      checked_command: '/usr/local/bin/codex',
      agent_version: '2.1.0',
      models: [{ id: 'fallback', label: 'Fallback', reasoning_efforts: [] }],
      model_source: 'fallback',
      model_reason: 'Probe unavailable',
    };
    expect(
      (
        await runnerApi.request(
          `/v1/runners/${runner.id}/checks/${first.id}/result`,
          json('POST', {
            result,
            error: 'not-null',
          }),
        )
      ).status,
    ).toBe(400);
    const completed = await runnerApi.request(
      `/v1/runners/${runner.id}/checks/${first.id}/result`,
      json('POST', {
        result,
        error: null,
      }),
    );
    expect(completed.status).toBe(200);
    expect(await completed.json()).toMatchObject({
      check: { id: first.id, status: 'completed', result, error: null },
    });
    expect(store.runners.get(runner.id)).toMatchObject({
      agent_version: runner.agent_version,
      capabilities: runner.capabilities,
    });
    expect(
      (
        await runnerApi.request(
          `/v1/runners/${runner.id}/checks/${first.id}/result`,
          json('POST', {
            result,
            error: null,
          }),
        )
      ).status,
    ).toBe(409);

    const second = (await (await admin.request(checksPath, json('POST', {}))).json()).check;
    await runnerApi.request(`/v1/runners/${runner.id}/heartbeat`, json('POST', {}));
    now += 90_001;
    const replacement = (await (await admin.request(checksPath, json('POST', {}))).json()).check;
    expect(replacement.id).not.toBe(second.id);
    expect(replacement.status).toBe('pending');
    await runnerApi.request(`/v1/runners/${runner.id}/heartbeat`, json('POST', {}));
    const failed = await runnerApi.request(
      `/v1/runners/${runner.id}/checks/${replacement.id}/result`,
      json('POST', {
        result: null,
        error: 'CLI did not start',
      }),
    );
    expect(failed.status).toBe(200);
    expect(await failed.json()).toMatchObject({
      check: { id: replacement.id, status: 'failed', result: null, error: 'CLI did not start' },
    });
    expect(
      await (await admin.request(`/v1/organizations/${ORG}/agent-providers`)).json(),
    ).toMatchObject({
      runners: [{ id: runner.id, latest_check: { id: replacement.id, status: 'failed' } }],
    });
  });

  it('disconnects a device across runners and credentials and prevents stale heartbeat revival', async () => {
    const store = new MemoryAgentTaskStore();
    const runnerApi = createTaskRoutes({ store, authResolver: resolverFor(runCapabilities) });
    const { runner } = await registerRunner(
      runnerApi,
      {},
      { agent: 'codex', agent_credential_key_id: 'agent-codex' },
    );
    await registerRunner(runnerApi, {}, { agent: 'claude-code' });
    const keys = projectApiKeysForDisconnect();
    const admin = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      sessionServices: organizationSessionServices('ADMIN', keys.service),
    });
    const member = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      sessionServices: organizationSessionServices('MEMBER', keys.service),
    });
    const missingKeys = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      sessionServices: organizationSessionServices('ADMIN'),
    });
    const path = `/v1/organizations/${ORG}/agent-devices/device-1`;

    expect((await member.request(path, { method: 'DELETE' })).status).toBe(403);
    expect((await missingKeys.request(path, { method: 'DELETE' })).status).toBe(503);
    expect(store.runners.size).toBe(2);
    expect((await admin.request(path, { method: 'DELETE' })).status).toBe(204);
    expect(keys.store.revokeAgentDevice).toHaveBeenCalledExactlyOnceWith({
      organizationId: ORG,
      deviceId: 'device-1',
      runnerCredentialKeyIds: ['key-test', 'agent-codex'],
    });
    expect(store.runners.get(runner.id)).toMatchObject({
      disconnected_at: expect.any(Number),
      status: 'offline',
    });
    expect(
      (await runnerApi.request(`/v1/runners/${runner.id}/heartbeat`, json('POST', {}))).status,
    ).toBe(404);
    expect(await (await runnerApi.request(`${BASE}/runners`)).json()).toEqual({ runners: [] });
    expect(
      (
        await runnerApi.request(
          `${BASE}/tasks`,
          json('POST', {
            runner_id: runner.id,
            prompt: 'Disconnected',
          }),
        )
      ).status,
    ).toBe(404);
    expect((await admin.request(path, { method: 'DELETE' })).status).toBe(404);
  });

  it('retries runner and agent credential revocation after a partial disconnect failure', async () => {
    const store = new MemoryAgentTaskStore();
    const runnerApi = createTaskRoutes({ store, authResolver: resolverFor(runCapabilities) });
    await registerRunner(runnerApi, {}, { agent_credential_key_id: 'agent-key' });
    const revokeAgentDevice = vi
      .fn<ProjectApiKeyStore['revokeAgentDevice']>()
      .mockRejectedValueOnce(new Error('revoke failed after disconnect'))
      .mockResolvedValueOnce({ revokedKeyIds: ['key-test', 'agent-key'] })
      .mockResolvedValue(null);
    const keys = projectApiKeysForDisconnect(revokeAgentDevice);
    const admin = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      sessionServices: organizationSessionServices('ADMIN', keys.service),
    });
    const path = `/v1/organizations/${ORG}/agent-devices/device-1`;

    expect((await admin.request(path, { method: 'DELETE' })).status).toBe(500);
    expect((await admin.request(path, { method: 'DELETE' })).status).toBe(204);
    expect((await admin.request(path, { method: 'DELETE' })).status).toBe(404);
    expect(revokeAgentDevice).toHaveBeenCalledTimes(3);
    for (const call of revokeAgentDevice.mock.calls) {
      expect(call[0]).toEqual({
        organizationId: ORG,
        deviceId: 'device-1',
        runnerCredentialKeyIds: ['key-test', 'agent-key'],
      });
    }
  });

  it('lets a teammate dispatch without folders and lets an admin bind folders for later tasks', async () => {
    const store = new MemoryAgentTaskStore();
    const runnerApi = createTaskRoutes({ store, authResolver: resolverFor(runCapabilities) });
    const admin = createTaskRoutes({ store, authResolver: userResolverFor('ADMIN') });
    const member = createTaskRoutes({ store, authResolver: userResolverFor('MEMBER') });
    const { runner } = await registerRunner(runnerApi);
    const task = { runner_id: runner.id, prompt: 'Check the Linux install guide' };

    expect(await (await member.request(`${BASE}/source-folders`)).json()).toEqual({
      bindings: [],
      can_configure: false,
    });
    const unfiled = await member.request(`${BASE}/tasks`, json('POST', task));
    expect(unfiled.status).toBe(201);
    const unfiledTask = ((await unfiled.json()) as { task: AgentTask }).task;
    expect(unfiledTask).toMatchObject({ source_folders: [], stage: 'queued' });
    await member.request(`${BASE}/tasks/${unfiledTask.id}/cancel`, json('POST', {}));
    expect(
      (
        await member.request(
          `${BASE}/source-folders`,
          json('PUT', {
            device_id: 'device-1',
            folders: SOURCE_FOLDERS,
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await runnerApi.request(
          `${BASE}/source-folders`,
          json('PUT', {
            device_id: 'device-1',
            folders: SOURCE_FOLDERS,
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await admin.request(
          `${BASE}/source-folders`,
          json('PUT', {
            device_id: 'device-1',
            folders: [{ path: '   ', primary: true }],
          }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await admin.request(
          `${BASE}/source-folders`,
          json('PUT', {
            device_id: 'device-1',
            folders: [
              { path: '/a', primary: true },
              { path: '/b', primary: true },
            ],
          }),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await admin.request(
          `${BASE}/source-folders`,
          json('PUT', {
            device_id: 'unknown-device',
            folders: SOURCE_FOLDERS,
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await admin.request(
          `${BASE}/source-folders`,
          json('PUT', {
            device_id: 'device-1',
            folders: SOURCE_FOLDERS,
          }),
        )
      ).status,
    ).toBe(200);
    expect(await (await admin.request(`${BASE}/source-folders`)).json()).toEqual({
      bindings: [{ device_id: 'device-1', folders: SOURCE_FOLDERS }],
      can_configure: true,
    });
    const created = await member.request(`${BASE}/tasks`, json('POST', task));
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      task: { created_by_id: 'user-member', source_folders: SOURCE_FOLDERS, stage: 'queued' },
    });
    const updatedFolders = [{ path: '/workspace/other', primary: true }];
    await admin.request(
      `${BASE}/source-folders`,
      json('PUT', {
        device_id: 'device-1',
        folders: updatedFolders,
      }),
    );
    expect(
      await (
        await runnerApi.request(
          `/v1/runners/${runner.id}/runs/claim`,
          json('POST', { max_runs: 1 }),
        )
      ).json(),
    ).toMatchObject({ runs: [{ source_folders: SOURCE_FOLDERS }] });
  });

  it('filters tasks by coarse status group and rejects unknown groups', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const created = await createTask(app, runner.id, 'Queued task');

    const queued = await app.request(`${BASE}/tasks?status=queued`);
    expect(queued.status).toBe(200);
    expect(((await queued.json()) as { tasks: AgentTask[] }).tasks.map((task) => task.id)).toEqual([
      created.task.id,
    ]);

    const inProgress = await app.request(`${BASE}/tasks?status=in_progress`);
    expect(inProgress.status).toBe(200);
    expect(((await inProgress.json()) as { tasks: AgentTask[] }).tasks).toEqual([]);

    await claimRun(app, runner.id);
    const working = await app.request(`${BASE}/tasks?status=in_progress`);
    expect(((await working.json()) as { tasks: AgentTask[] }).tasks.map((task) => task.id)).toEqual(
      [created.task.id],
    );
    const queuedAfterClaim = await app.request(`${BASE}/tasks?status=queued`);
    expect(((await queuedAfterClaim.json()) as { tasks: AgentTask[] }).tasks).toEqual([]);

    expect((await app.request(`${BASE}/tasks?status=working`)).status).toBe(400);
  });

  it('registers a runner, creates a task, and drives it through the claim lifecycle to review', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);

    const runners = await app.request(`${BASE}/runners`);
    expect(runners.status).toBe(200);
    const runnersBody = (await runners.json()) as {
      runners: Array<{ id: string; online: boolean }>;
    };
    expect(runnersBody.runners).toEqual([expect.objectContaining({ id: runner.id, online: true })]);

    const invalidModel = await app.request(`${BASE}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runner_id: runner.id, prompt: 'Fix it', model: 'unknown' }),
    });
    expect(invalidModel.status).toBe(400);

    const created = await app.request(`${BASE}/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runner_id: runner.id,
        prompt: 'Fix the failing test',
        model: 'sonnet',
        reasoning_effort: 'high',
        context_refs: [{ kind: 'session', id: 'sess-1', label: 'Login trace' }],
      }),
    });
    expect(created.status).toBe(201);
    const taskView = ((await created.json()) as { task: AgentTask & { latest_run: AgentTaskRun } })
      .task;
    expect(taskView).toMatchObject({
      stage: 'queued',
      created_by_type: 'api_key',
      created_by_id: 'key-test',
      context_refs: [{ kind: 'session', id: 'sess-1', label: 'Login trace' }],
    });
    const runId = taskView.latest_run.id;
    expect(taskView.latest_run).toMatchObject({
      task_id: taskView.id,
      runner_id: runner.id,
      agent: 'claude',
      status: 'queued',
    });

    const claimed = await claimRun(app, runner.id);
    expect(claimed.runs).toHaveLength(1);
    expect(claimed.runs[0]).toMatchObject({
      id: runId,
      status: 'dispatched',
      attempts: 1,
      lease_expires_at: 10_000 + AGENT_TASK_LEASE_MS,
    });
    expect(claimed.wake_seq).toBe(1);

    const working = await (await app.request(`${BASE}/tasks/${taskView.id}`)).json();
    expect(working).toMatchObject({ task: { stage: 'working' } });

    const started = await app.request(
      `${BASE}/runners/${runner.id}/runs/${runId}/start`,
      runPost(),
    );
    expect(started.status).toBe(200);
    expect(((await started.json()) as { run: AgentTaskRun }).run.status).toBe('running');

    const messages = await app.request(`${BASE}/runners/${runner.id}/runs/${runId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attempt: 1,
        messages: [
          { seq: 1, kind: 'text', payload: { text: 'Working' } },
          { seq: 2, kind: 'result', payload: { text: 'Done' } },
        ],
      }),
    });
    expect(messages.status).toBe(200);
    expect(((await messages.json()) as { accepted: number }).accepted).toBe(2);

    const completed = await app.request(`${BASE}/runners/${runner.id}/runs/${runId}/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attempt: 1, result: { agent_session_id: 'sess-9' } }),
    });
    expect(completed.status).toBe(200);
    expect(((await completed.json()) as { run: AgentTaskRun }).run).toMatchObject({
      status: 'completed',
      agent_session_id: 'sess-9',
      result: { agent_session_id: 'sess-9' },
    });

    const detail = await (await app.request(`${BASE}/tasks/${taskView.id}`)).json();
    expect(detail).toMatchObject({
      task: {
        stage: 'review',
        latest_run: { id: runId, status: 'completed', agent_session_id: 'sess-9' },
      },
    });

    const listedMessages = await app.request(
      `${BASE}/tasks/${taskView.id}/messages?after_seq=0&run_id=${runId}`,
    );
    expect(listedMessages.status).toBe(200);
    const messageBody = (await listedMessages.json()) as { messages: AgentTaskMessage[] };
    expect(messageBody.messages.map((message) => message.seq)).toEqual([1, 2]);
    expect(messageBody.messages.every((message) => message.run_id === runId)).toBe(true);

    const accepted = await app.request(`${BASE}/tasks/${taskView.id}/accept`, json('POST', {}));
    expect(accepted.status).toBe(200);
    const events = await app.request(`${BASE}/tasks/${taskView.id}/events`);
    expect(events.status).toBe(200);
    expect(events.headers.get('content-type')).toContain('text/event-stream');
    const streamText = await events.text();
    expect(streamText).toContain('event: snapshot');
    expect(streamText).toContain('event: done');
  });

  it('collects team comments, requests changes with a new run, and accepts the result', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const member = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app, { session_resume: true });
    const { task } = await createTask(app, runner.id, 'Fix the failing test');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'First attempt', agent_session_id: 'sess-1' } }),
    );

    const comment = await member.request(
      `${BASE}/tasks/${task.id}/comments`,
      json('POST', { body: 'Also cover UTC+8.' }),
    );
    expect(comment.status).toBe(201);
    expect(await comment.json()).toMatchObject({
      comment: { kind: 'comment', author_type: 'user', author_id: 'user-member' },
      task: { stage: 'review' },
    });

    const rejected = await member.request(
      `${BASE}/tasks/${task.id}/request-changes`,
      json('POST', { feedback: 'Add a regression test.' }),
    );
    expect(rejected.status).toBe(200);
    const rejectedTask = (
      (await rejected.json()) as {
        task: AgentTask & { latest_run: AgentTaskRun };
      }
    ).task;
    expect(rejectedTask.stage).toBe('queued');
    expect(rejectedTask.latest_run).toMatchObject({
      status: 'queued',
      task_id: task.id,
      resume_agent_session_id: 'sess-1',
    });
    expect(rejectedTask.latest_run.prompt).toContain('Also cover UTC+8.');
    expect(rejectedTask.latest_run.prompt).toContain('Requested changes: Add a regression test.');

    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    expect(secondRun.id).toBe(rejectedTask.latest_run.id);
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/complete`,
      runPost({ result: { text: 'Second attempt' } }),
    );

    const accepted = await member.request(
      `${BASE}/tasks/${task.id}/accept`,
      json('POST', { comment: 'Looks good.' }),
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({
      task: {
        stage: 'accepted',
        accepted_by_type: 'user',
        accepted_by_id: 'user-member',
      },
    });
    expect((await app.request(`${BASE}/tasks/${task.id}/accept`, { method: 'POST' })).status).toBe(
      409,
    );

    const thread = (await (await app.request(`${BASE}/tasks/${task.id}/thread`)).json()) as {
      comments: AgentTaskComment[];
      questions: AgentTaskQuestion[];
    };
    expect(thread.comments.map((entry) => entry.kind)).toEqual(['comment', 'rejection', 'comment']);
    const runs = (await (await app.request(`${BASE}/tasks/${task.id}/runs`)).json()) as {
      runs: AgentTaskRun[];
    };
    expect(runs.runs.map((run) => run.status)).toEqual(['completed', 'completed']);
  });

  it('records mention and reply notifications for task comments', async () => {
    const store = new MemoryAgentTaskStore();
    const recorded: RecordInboxActivityInput[] = [];
    const service = new TaskService({
      store,
      inboxStore: {
        recordInboxActivities: async (inputs) => {
          recorded.push(...inputs);
        },
      } as unknown as InboxStore,
      memberDirectory: {
        listMembers: async () => [
          { userId: 'user-admin', name: 'Ada Admin', email: 'ada@example.test' },
          { userId: 'user-member', name: 'Mina Member', email: 'mina@example.test' },
        ],
      },
      now: () => 10_000,
    });
    const app = createTaskRoutes({
      store,
      authResolver: resolverFor(runCapabilities),
      service,
      now: () => 10_000,
    });
    const member = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      service,
      now: () => 10_000,
    });
    const admin = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      service,
      now: () => 10_000,
    });
    await store.setTaskSourceFolders(PROJECT, 'device-1', SOURCE_FOLDERS);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(admin, runner.id, 'Fix the failing test');

    const first = await admin.request(
      `${BASE}/tasks/${task.id}/comments`,
      json('POST', { body: 'Thanks @Mina Member, please check.' }),
    );
    expect(first.status).toBe(201);
    const firstComment = ((await first.json()) as { comment: AgentTaskComment }).comment;
    expect(firstComment.reply_to_comment_id).toBeNull();
    expect(recorded).toEqual([
      expect.objectContaining({
        recipientUserId: 'user-member',
        kind: 'mention',
        commentId: firstComment.id,
        excerpt: 'Thanks @Mina Member, please check.',
      }),
    ]);

    recorded.length = 0;
    const second = await member.request(
      `${BASE}/tasks/${task.id}/comments`,
      json('POST', { body: 'On it.', reply_to_comment_id: firstComment.id }),
    );
    expect(second.status).toBe(201);
    const secondComment = ((await second.json()) as { comment: AgentTaskComment }).comment;
    expect(secondComment.reply_to_comment_id).toBe(firstComment.id);
    expect(recorded).toEqual([
      expect.objectContaining({
        recipientUserId: 'user-admin',
        kind: 'reply',
        commentId: secondComment.id,
      }),
    ]);

    const missing = await member.request(
      `${BASE}/tasks/${task.id}/comments`,
      json('POST', { body: 'Hm', reply_to_comment_id: 'atcm_missing' }),
    );
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({
      error: { code: 'REPLY_TARGET_NOT_FOUND' },
    });
  });

  it('stores comment images and serves them only through the project read route', async () => {
    const store = new MemoryAgentTaskStore();
    const { blobs, store: blobStore } = memoryBlobStore();
    const app = await createApp(store, runCapabilities, blobStore);
    const member = createTaskRoutes({
      store,
      blobStore,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the failing test');
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const form = new FormData();
    form.append('body', 'See the screenshot.');
    form.append('images', new File([pngBytes], 'screenshot.png', { type: 'image/png' }));
    const created = await member.request(`${BASE}/tasks/${task.id}/comments`, {
      method: 'POST',
      body: form,
    });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { comment: AgentTaskComment };
    expect(body.comment).toMatchObject({
      body: 'See the screenshot.',
      attachments: [
        {
          kind: 'image',
          mime_type: 'image/png',
          size_bytes: pngBytes.byteLength,
          filename: 'screenshot.png',
        },
      ],
    });
    const attachment = body.comment.attachments[0]!;
    expect(attachment.id.startsWith('atca')).toBe(true);
    expect([...blobs.keys()]).toEqual([
      expect.stringMatching(
        /^projects\/test-project\/blobs\/\d{4}\/\d{2}\/\d{2}\/task-attachments\/atca/,
      ),
    ]);

    const image = await member.request(`${BASE}/tasks/${task.id}/attachments/${attachment.id}`);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('x-content-type-options')).toBe('nosniff');
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(pngBytes);

    const imageOnlyForm = new FormData();
    imageOnlyForm.append('images', new File([pngBytes], 'only.png', { type: 'image/png' }));
    const imageOnly = await member.request(`${BASE}/tasks/${task.id}/comments`, {
      method: 'POST',
      body: imageOnlyForm,
    });
    expect(imageOnly.status).toBe(201);
    expect(await imageOnly.json()).toMatchObject({ comment: { body: '', attachments: [{}] } });
  });

  it('rejects unsupported comment images and comments without text or images', async () => {
    const store = new MemoryAgentTaskStore();
    const { store: blobStore } = memoryBlobStore();
    const app = await createApp(store, runCapabilities, blobStore);
    const member = createTaskRoutes({
      store,
      blobStore,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the failing test');

    const unsupported = new FormData();
    unsupported.append('images', new File(['not an image'], 'notes.txt', { type: 'text/plain' }));
    const unsupportedResponse = await member.request(`${BASE}/tasks/${task.id}/comments`, {
      method: 'POST',
      body: unsupported,
    });
    expect(unsupportedResponse.status).toBe(400);
    expect(await unsupportedResponse.json()).toMatchObject({
      error: { code: 'UNSUPPORTED_IMAGE_TYPE' },
    });

    const empty = new FormData();
    const emptyResponse = await member.request(`${BASE}/tasks/${task.id}/comments`, {
      method: 'POST',
      body: empty,
    });
    expect(emptyResponse.status).toBe(400);
    expect(await emptyResponse.json()).toMatchObject({ error: { code: 'FIELD_REQUIRED' } });

    const tooMany = new FormData();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    for (let index = 0; index < 5; index += 1) {
      tooMany.append('images', new File([pngBytes], `image-${index}.png`, { type: 'image/png' }));
    }
    const tooManyResponse = await member.request(`${BASE}/tasks/${task.id}/comments`, {
      method: 'POST',
      body: tooMany,
    });
    expect(tooManyResponse.status).toBe(400);
    expect(await tooManyResponse.json()).toMatchObject({ error: { code: 'TOO_MANY_IMAGES' } });
  });

  it('returns 503 when comment image storage is not configured', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const member = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the failing test');
    const form = new FormData();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    form.append('images', new File([pngBytes], 'screenshot.png', { type: 'image/png' }));
    const response = await member.request(`${BASE}/tasks/${task.id}/comments`, {
      method: 'POST',
      body: form,
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: 'IMAGE_STORAGE_UNAVAILABLE' },
    });
  });

  it('stores images attached to a new task and delivers them to the runner', async () => {
    const store = new MemoryAgentTaskStore();
    const { blobs, store: blobStore } = memoryBlobStore();
    const app = await createApp(store, runCapabilities, blobStore);
    const member = createTaskRoutes({
      store,
      blobStore,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const missingPrompt = await member.request(
      `${BASE}/tasks`,
      json('POST', { runner_id: runner.id }),
    );
    expect(missingPrompt.status).toBe(400);

    const form = new FormData();
    form.append('runner_id', runner.id);
    form.append('prompt', 'Match the header to the screenshot.');
    form.append(
      'context_refs',
      JSON.stringify([{ kind: 'session', id: 'sess-1', label: 'Login' }]),
    );
    form.append('images', new File([pngBytes], 'header.png', { type: 'image/png' }));
    const created = await member.request(`${BASE}/tasks`, { method: 'POST', body: form });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { task: AgentTask & { latest_run: AgentTaskRun } };
    expect(body.task).toMatchObject({
      prompt: 'Match the header to the screenshot.',
      context_refs: [{ kind: 'session', id: 'sess-1', label: 'Login' }],
      attachments: [{ kind: 'image', mime_type: 'image/png', filename: 'header.png' }],
    });
    const attachment = body.task.attachments[0]!;
    expect([...blobs.keys()]).toEqual([
      expect.stringMatching(
        /^projects\/test-project\/blobs\/\d{4}\/\d{2}\/\d{2}\/task-attachments\/atca/,
      ),
    ]);

    const run = (await claimRun(app, runner.id)).runs[0]!;
    expect(run.attachments).toMatchObject([
      { id: attachment.id, filename: 'header.png', mime_type: 'image/png' },
    ]);
    const runnerImage = await app.request(
      `${BASE}/runners/${runner.id}/runs/${run.id}/attachments/${attachment.id}`,
    );
    expect(runnerImage.status).toBe(200);
    expect(new Uint8Array(await runnerImage.arrayBuffer())).toEqual(pngBytes);
    const threadImage = await member.request(
      `${BASE}/tasks/${body.task.id}/attachments/${attachment.id}`,
    );
    expect(threadImage.status).toBe(200);

    const imageOnlyForm = new FormData();
    imageOnlyForm.append('runner_id', runner.id);
    imageOnlyForm.append('images', new File([pngBytes], 'only.png', { type: 'image/png' }));
    const imageOnly = await member.request(`${BASE}/tasks`, {
      method: 'POST',
      body: imageOnlyForm,
    });
    expect(imageOnly.status).toBe(201);
    expect(await imageOnly.json()).toMatchObject({
      task: { prompt: '', attachments: [{ filename: 'only.png' }] },
    });
  });

  it('stores images attached to follow-ups and lets the runner read them', async () => {
    const store = new MemoryAgentTaskStore();
    const { store: blobStore } = memoryBlobStore();
    const app = await createApp(store, runCapabilities, blobStore);
    const member = createTaskRoutes({
      store,
      blobStore,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the layout');
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    const asked = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/question`,
      runPost({ text: 'Which layout?', result: {} }),
    );
    const question = ((await asked.json()) as { question: AgentTaskQuestion }).question;

    const answerForm = new FormData();
    answerForm.append('answer', 'Use the compact layout.');
    answerForm.append('images', new File([pngBytes], 'answer.png', { type: 'image/png' }));
    const answered = await member.request(
      `${BASE}/tasks/${task.id}/questions/${question.id}/answer`,
      { method: 'POST', body: answerForm },
    );
    expect(answered.status).toBe(200);
    const thread = (await (await app.request(`${BASE}/tasks/${task.id}/thread`)).json()) as {
      comments: AgentTaskComment[];
      questions: AgentTaskQuestion[];
    };
    const answerAttachment = thread.questions[0]!.answer_attachments[0]!;
    expect(thread.questions[0]).toMatchObject({
      status: 'answered',
      answer: 'Use the compact layout.',
      answer_attachments: [{ kind: 'image', mime_type: 'image/png', filename: 'answer.png' }],
    });

    const followUp = (await claimRun(app, runner.id)).runs[0]!;
    expect(followUp.prompt).toContain(
      'Team answer: Use the compact layout. [attached image: answer.png]',
    );
    expect(followUp.attachments).toMatchObject([
      { id: answerAttachment.id, filename: 'answer.png', mime_type: 'image/png' },
    ]);

    const runnerImage = await app.request(
      `${BASE}/runners/${runner.id}/runs/${followUp.id}/attachments/${answerAttachment.id}`,
    );
    expect(runnerImage.status).toBe(200);
    expect(runnerImage.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await runnerImage.arrayBuffer())).toEqual(pngBytes);

    const memberImage = await member.request(
      `${BASE}/tasks/${task.id}/attachments/${answerAttachment.id}`,
    );
    expect(memberImage.status).toBe(200);

    await app.request(`${BASE}/runners/${runner.id}/runs/${followUp.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${followUp.id}/complete`,
      runPost({ result: { text: 'Done' } }),
    );

    const changesForm = new FormData();
    changesForm.append('images', new File([pngBytes], 'visual-bug.png', { type: 'image/png' }));
    const changes = await member.request(`${BASE}/tasks/${task.id}/request-changes`, {
      method: 'POST',
      body: changesForm,
    });
    expect(changes.status).toBe(200);
    const changesTask = (
      (await changes.json()) as { task: AgentTask & { latest_run: AgentTaskRun } }
    ).task;
    expect(changesTask.latest_run.prompt).toContain(
      'Requested changes: [attached image: visual-bug.png]',
    );
    const threadAfterChanges = (await (
      await app.request(`${BASE}/tasks/${task.id}/thread`)
    ).json()) as { comments: AgentTaskComment[] };
    expect(threadAfterChanges.comments.at(-1)).toMatchObject({
      kind: 'rejection',
      body: '',
      attachments: [{ kind: 'image', filename: 'visual-bug.png' }],
    });

    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/fail`,
      runPost({ failure_reason: 'agent_error', error: 'boom' }),
    );
    const continueForm = new FormData();
    continueForm.append('images', new File([pngBytes], 'context.png', { type: 'image/png' }));
    const continued = await member.request(`${BASE}/tasks/${task.id}/continue`, {
      method: 'POST',
      body: continueForm,
    });
    expect(continued.status).toBe(200);
    const continuedTask = (
      (await continued.json()) as { task: AgentTask & { latest_run: AgentTaskRun } }
    ).task;
    expect(continuedTask.latest_run.prompt).toContain(
      'Team comment: [attached image: context.png]',
    );
  });

  it('parks a task on a runner question and resumes with the answer in the next run', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Reproduce the timezone failure');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());

    const asked = await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/question`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attempt: 1,
        text: 'Which timezone should I reproduce with?',
        result: { text: 'Need a decision.' },
      }),
    });
    expect(asked.status).toBe(200);
    const askedBody = (await asked.json()) as { run: AgentTaskRun; question: AgentTaskQuestion };
    expect(askedBody.run.status).toBe('completed');
    expect(askedBody.question).toMatchObject({
      status: 'open',
      text: 'Which timezone should I reproduce with?',
      run_id: firstRun.id,
    });

    const waiting = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTask & { open_question: AgentTaskQuestion };
    };
    expect(waiting.task.stage).toBe('needs_input');
    expect(waiting.task.open_question.id).toBe(askedBody.question.id);

    const continueBlocked = await app.request(`${BASE}/tasks/${task.id}/continue`, {
      method: 'POST',
    });
    expect(continueBlocked.status).toBe(409);

    const answered = await app.request(
      `${BASE}/tasks/${task.id}/questions/${askedBody.question.id}/answer`,
      json('POST', { answer: 'UTC+8' }),
    );
    expect(answered.status).toBe(200);
    const resumed = ((await answered.json()) as { task: AgentTask & { latest_run: AgentTaskRun } })
      .task;
    expect(resumed.stage).toBe('queued');
    expect(resumed.latest_run.status).toBe('queued');
    expect(resumed.latest_run.prompt).toContain(
      'Question: Which timezone should I reproduce with?',
    );
    expect(resumed.latest_run.prompt).toContain('Team answer: UTC+8');

    expect(
      (
        await app.request(
          `${BASE}/tasks/${task.id}/questions/${askedBody.question.id}/answer`,
          json('POST', { answer: 'UTC' }),
        )
      ).status,
    ).toBe(409);
  });

  it('lets the question responder answer a runner question without parking the task', async () => {
    const store = new MemoryAgentTaskStore();
    await store.setTaskSourceFolders(PROJECT, 'device-1', SOURCE_FOLDERS);
    const askedQuestions: AgentTaskQuestion[] = [];
    const humanAnswers: string[] = [];
    let autoAnswer = true;
    const app = createTaskRoutes({
      authResolver: resolverFor(runCapabilities),
      store,
      now: () => 10_000,
      sleep: async () => undefined,
      questionResponder: {
        async resolveTaskQuestion(input) {
          askedQuestions.push(input.question);
          return autoAnswer
            ? { answer: 'UTC+8', actor: { type: 'provon', id: 'questions' } }
            : null;
        },
        async recordHumanAnswer(input) {
          humanAnswers.push(input.answer);
        },
      },
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Reproduce the timezone failure');

    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    const autoAsked = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/question`,
      runPost({
        text: 'Which timezone should I reproduce with?',
        result: { text: 'Need a decision.' },
      }),
    );
    expect(autoAsked.status).toBe(200);
    const autoBody = (await autoAsked.json()) as {
      run: AgentTaskRun;
      question: AgentTaskQuestion;
    };
    expect(autoBody.question).toMatchObject({
      status: 'answered',
      answer: 'UTC+8',
      answered_by_type: 'provon',
      answered_by_id: 'questions',
    });
    expect(askedQuestions).toHaveLength(1);
    expect(humanAnswers).toHaveLength(0);

    const afterAuto = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTask & { latest_run: AgentTaskRun; open_question: AgentTaskQuestion | null };
    };
    expect(afterAuto.task.stage).toBe('queued');
    expect(afterAuto.task.open_question).toBeNull();
    expect(afterAuto.task.latest_run.status).toBe('queued');
    expect(afterAuto.task.latest_run.prompt).toContain(
      'Question: Which timezone should I reproduce with?',
    );
    expect(afterAuto.task.latest_run.prompt).toContain('Team answer: UTC+8');

    autoAnswer = false;
    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, runPost());
    const manualAsked = await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/question`,
      runPost({
        text: 'Which database should I target?',
        result: { text: 'Need a decision.' },
      }),
    );
    const manualBody = (await manualAsked.json()) as { question: AgentTaskQuestion };
    expect(manualBody.question.status).toBe('open');

    const answered = await app.request(
      `${BASE}/tasks/${task.id}/questions/${manualBody.question.id}/answer`,
      json('POST', { answer: 'Postgres' }),
    );
    expect(answered.status).toBe(200);
    expect(humanAnswers).toEqual(['Postgres']);
  });

  it('parks a failed run on the team and continues with a note', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the flaky test');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/fail`,
      runPost({ failure_reason: 'agent_error', error: 'boom' }),
    );

    const failed = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTask & { latest_run: AgentTaskRun };
    };
    expect(failed.task.stage).toBe('needs_input');
    expect(failed.task.latest_run).toMatchObject({
      status: 'failed',
      failure_reason: 'agent_error',
    });

    const continued = await app.request(
      `${BASE}/tasks/${task.id}/continue`,
      json('POST', { note: 'Run the suite with a single worker.' }),
    );
    expect(continued.status).toBe(200);
    const resumed = (
      (await continued.json()) as {
        task: AgentTask & { latest_run: AgentTaskRun };
      }
    ).task;
    expect(resumed.stage).toBe('queued');
    expect(resumed.latest_run.status).toBe('queued');
    expect(resumed.latest_run.prompt).toContain(
      'Team comment: Run the suite with a single worker.',
    );
  });

  it('carries confirmed progress into the next run', async () => {
    const store = new MemoryAgentTaskStore();
    const runnerApp = await createApp(store);
    const memberApp = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(runnerApp, { session_resume: true });
    const { task } = await createTask(memberApp, runner.id, 'Open a PR for CSV export');
    const run = (await claimRun(runnerApp, runner.id)).runs[0]!;
    const runPath = `${BASE}/runners/${runner.id}/runs/${run.id}`;
    await runnerApp.request(`${runPath}/start`, runPost());

    const head = 'b'.repeat(40);
    const failed = await runnerApp.request(
      `${runPath}/fail`,
      runPost({
        failure_reason: 'git_push_authentication',
        error: 'Git rejected authentication during the last push.',
        result: {
          agent_session_id: 'saved-session',
          base_commit: 'a'.repeat(40),
          head_commit: head,
        },
      }),
    );
    expect(failed.status).toBe(200);

    const continued = await memberApp.request(
      `${BASE}/tasks/${task.id}/continue`,
      json('POST', {}),
    );
    expect(continued.status).toBe(200);
    expect(await continued.json()).toMatchObject({
      task: {
        latest_run: {
          resume_agent_session_id: 'saved-session',
          prompt: expect.stringContaining(`Last confirmed progress: commit ${head.slice(0, 12)}.`),
        },
      },
    });
  });

  it('queues session resume only when the runner reports session-resume support', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix session resume');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { agent_session_id: 'sess-old' } }),
    );

    const changes = await app.request(
      `${BASE}/tasks/${task.id}/request-changes`,
      json('POST', { feedback: 'Retry without session resume.' }),
    );
    expect(changes.status).toBe(200);
    const body = (await changes.json()) as { task: { latest_run: AgentTaskRun } };
    expect(body.task.latest_run.resume_agent_session_id).toBeNull();
  });

  it('rebuilds full history when the next run cannot resume the previous session', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const member = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(member, runner.id, 'Write the launch brief');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'Draft ready', agent_session_id: 'sess-old' } }),
    );
    await member.request(
      `${BASE}/tasks/${task.id}/comments`,
      json('POST', { body: 'Audience: enterprise admins.' }),
    );
    const changes = await member.request(
      `${BASE}/tasks/${task.id}/request-changes`,
      json('POST', { feedback: 'Add a one-page summary.' }),
    );
    expect(changes.status).toBe(200);
    const latest = ((await changes.json()) as { task: { latest_run: AgentTaskRun } }).task
      .latest_run;
    expect(latest.resume_agent_session_id).toBeNull();
    expect(latest.prompt).toContain('Team comment: Audience: enterprise admins.');
    expect(latest.prompt).toContain('claude reply: Draft ready');
    expect(latest.prompt).toContain('Requested changes: Add a one-page summary.');
    expect(latest.prompt).toContain(
      'You are starting a new agent session. Use the task context provided here.',
    );
  });

  it('rejects runner reports from a superseded attempt', async () => {
    const store = new MemoryAgentTaskStore();
    let now = 10_000;
    await store.setTaskSourceFolders(PROJECT, 'device-1', SOURCE_FOLDERS);
    const app = createTaskRoutes({
      authResolver: resolverFor(runCapabilities),
      store,
      now: () => now,
      sleep: async () => undefined,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Lease retry task');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    expect(firstRun.attempts).toBe(1);
    now += AGENT_TASK_LEASE_MS + 1;
    const reclaimed = (await claimRun(app, runner.id)).runs[0]!;
    expect(reclaimed).toMatchObject({ id: firstRun.id, attempts: 2 });

    const staleStart = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`,
      runPost({}, 1),
    );
    expect(staleStart.status).toBe(409);
    const staleMessages = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/messages`,
      runPost({ messages: [{ seq: 1, kind: 'text', payload: { text: 'Late' } }] }, 1),
    );
    expect(staleMessages.status).toBe(409);
    const staleComplete = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'Late' } }, 1),
    );
    expect(staleComplete.status).toBe(409);
    const staleFail = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/fail`,
      runPost({ failure_reason: 'agent_error', error: 'Late' }, 1),
    );
    expect(staleFail.status).toBe(409);
    const staleQuestion = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/question`,
      runPost({ text: 'Late question?', result: {} }, 1),
    );
    expect(staleQuestion.status).toBe(409);
    expect(store.runs.get(firstRun.id)?.status).toBe('dispatched');
    expect((await store.getTask(PROJECT, task.id))?.stage).toBe('working');

    const started = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`,
      runPost({}, 2),
    );
    expect(started.status).toBe(200);
    const completed = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'Done' } }, 2),
    );
    expect(completed.status).toBe(200);
    expect((await store.getTask(PROJECT, task.id))?.stage).toBe('review');
  });

  it('keeps the session id on cancel-ack and resolves trace subjects by run ownership', async () => {
    const store = new MemoryAgentTaskStore();
    const traceCalls: Array<{ projectId: string; runId: string }> = [];
    const app = createTaskRoutes({
      store,
      authResolver: resolverFor(runCapabilities),
      now: () => 10_000,
      sleep: async () => undefined,
      taskRunTraceReader: async (projectId, runId) => {
        traceCalls.push({ projectId, runId });
        return null;
      },
    });
    await store.setTaskSourceFolders(PROJECT, 'device-1', SOURCE_FOLDERS);
    const { runner } = await registerRunner(app, { session_resume: true });
    const { task } = await createTask(app, runner.id, 'Cancel then continue');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/messages`,
      runPost({
        messages: [{ seq: 1, kind: 'session', payload: { agent_session_id: 'sess-cancelled' } }],
      }),
    );
    expect(store.runs.get(firstRun.id)?.agent_session_id).toBe('sess-cancelled');

    const ack = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/cancel-ack`,
      runPost({ result: { agent_session_id: 'sess-cancelled' } }),
    );
    expect(ack.status).toBe(200);
    expect(((await ack.json()) as { run: AgentTaskRun }).run).toMatchObject({
      status: 'cancelled',
      agent_session_id: 'sess-cancelled',
    });

    const traceResponse = await app.request(`${BASE}/tasks/${task.id}/runs/${firstRun.id}/trace`, {
      method: 'GET',
    });
    expect(traceResponse.status).toBe(200);
    expect(await traceResponse.json()).toEqual({ subject: null });
    expect(traceCalls).toEqual([{ projectId: PROJECT, runId: firstRun.id }]);
    const foreignRunTrace = await app.request(`${BASE}/tasks/${task.id}/runs/other-run/trace`, {
      method: 'GET',
    });
    expect(foreignRunTrace.status).toBe(404);

    const second = await createTask(app, runner.id, 'Fail without session checkpoint');
    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/messages`,
      runPost({
        messages: [{ seq: 1, kind: 'session', payload: { agent_session_id: 'sess-from-message' } }],
      }),
    );
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/fail`,
      runPost({ failure_reason: 'agent_error', error: 'agent crashed', result: {} }),
    );
    expect(store.runs.get(secondRun.id)?.agent_session_id).toBe('sess-from-message');

    const continued = await app.request(
      `${BASE}/tasks/${second.task.id}/continue`,
      json('POST', { note: 'Continue after crash.' }),
    );
    expect(continued.status).toBe(200);
    const resumed = ((await continued.json()) as { task: { latest_run: AgentTaskRun } }).task
      .latest_run;
    expect(resumed).toMatchObject({
      agent_session_id: null,
      resume_agent_session_id: 'sess-from-message',
    });
    expect((await claimRun(app, runner.id)).runs[0]).toMatchObject({
      id: resumed.id,
      resume_agent_session_id: 'sess-from-message',
    });
  });

  it('rejects malformed and non-object cancel-ack bodies with 400', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    await createTask(app, runner.id, 'Cancel ack validation');
    const run = (await claimRun(app, runner.id)).runs[0]!;
    const path = `${BASE}/runners/${runner.id}/runs/${run.id}/cancel-ack`;

    const malformed = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: 'INVALID_JSON' } });

    const array = await app.request(path, json('POST', []));
    expect(array.status).toBe(400);
    expect(await array.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });

    const missingAttempt = await app.request(path, json('POST', {}));
    expect(missingAttempt.status).toBe(400);
    expect(await missingAttempt.json()).toMatchObject({ error: { code: 'FIELD_REQUIRED' } });
  });

  it('waits on an offline runner and cancels queued and running work appropriately', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    await store.markRunnerOffline(ORG, runner.id, 10_000);

    const waiting = await createTask(app, runner.id, 'Offline task');
    expect(waiting.task).toMatchObject({
      stage: 'queued',
      attention: {
        kind: 'reconnect',
        headline: 'Waiting for macbook to come online',
        guidance: 'Start the runner on macbook to run this task.',
      },
    });
    expect((await claimRun(app, runner.id)).runs).toEqual([]);

    await app.request(`/v1/runners/${runner.id}/heartbeat`, { method: 'POST' });
    const claimedWaiting = (await claimRun(app, runner.id)).runs;
    expect(claimedWaiting).toHaveLength(1);
    expect(
      (
        (await (await app.request(`${BASE}/tasks/${waiting.task.id}`)).json()) as {
          task: AgentTask;
        }
      ).task.stage,
    ).toBe('working');
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${claimedWaiting[0]!.id}/complete`,
      runPost({ result: { text: 'done' } }),
    );

    const queued = await createTask(app, runner.id, 'queued task');
    const cancelQueued = await app.request(`${BASE}/tasks/${queued.task.id}/cancel`, {
      method: 'POST',
    });
    expect(((await cancelQueued.json()) as { task: AgentTask }).task.stage).toBe('canceled');
    const queuedRuns = (await (
      await app.request(`${BASE}/tasks/${queued.task.id}/runs`)
    ).json()) as {
      runs: AgentTaskRun[];
    };
    expect(queuedRuns.runs[0]!.status).toBe('cancelled');

    const running = await createTask(app, runner.id, 'running task');
    const run = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${run.id}/start`, runPost());
    const cancelRunning = await app.request(`${BASE}/tasks/${running.task.id}/cancel`, {
      method: 'POST',
    });
    const cancelBody = (await cancelRunning.json()) as {
      task: AgentTask & { latest_run: AgentTaskRun };
    };
    expect(cancelBody.task.stage).toBe('working');
    expect(cancelBody.task.latest_run).toMatchObject({
      status: 'running',
      cancel_requested_at: 10_000,
    });

    const heartbeat = await app.request(`/v1/runners/${runner.id}/heartbeat`, {
      method: 'POST',
    });
    expect(await heartbeat.json()).toMatchObject({
      cancel_run_ids: [run.id],
      next_heartbeat_ms: 15_000,
    });

    const ack = await app.request(
      `${BASE}/runners/${runner.id}/runs/${run.id}/cancel-ack`,
      runPost(),
    );
    expect(((await ack.json()) as { run: AgentTaskRun }).run.status).toBe('cancelled');
    expect(
      (
        (await (await app.request(`${BASE}/tasks/${running.task.id}`)).json()) as {
          task: AgentTask;
        }
      ).task.stage,
    ).toBe('canceled');
  });

  it('requires the matching capability for each access mode', async () => {
    const store = new MemoryAgentTaskStore();
    const readOnlyApp = await createApp(store, ['tasks:read']);

    const register = await readOnlyApp.request(`/v1/runners/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ device_id: 'device-1', device_name: 'mac', agent: 'claude' }),
    });
    expect(register.status).toBe(403);

    const list = await readOnlyApp.request(`${BASE}/tasks`);
    expect(list.status).toBe(200);
  });

  it('rejects claim for an unknown runner', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const response = await app.request(`/v1/runners/atrt_missing/runs/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ max_runs: 1 }),
    });
    expect(response.status).toBe(404);
  });

  it('runs two projects on one runner while isolating a different organization', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    store.runners.get(runner.id)!.max_concurrent_tasks = 2;
    const otherOrgApp = createTaskRoutes({
      store,
      authResolver: resolverFor(runCapabilities, OTHER_ORG),
      now: () => 10_000,
      sleep: async () => undefined,
    });
    const { runner: otherRunner } = await registerRunner(otherOrgApp);

    const first = await createTask(app, runner.id, 'First project task');
    const secondResponse = await app.request(
      `${SECOND_BASE}/tasks`,
      json('POST', { runner_id: runner.id, prompt: 'Second project task' }),
    );
    expect(secondResponse.status).toBe(201);
    const second = (await secondResponse.json()) as {
      task: AgentTask & { latest_run: AgentTaskRun | null };
    };

    expect((await claimRun(otherOrgApp, otherRunner.id)).runs).toEqual([]);
    const crossOrgClaim = await otherOrgApp.request(
      `/v1/runners/${runner.id}/runs/claim`,
      json('POST', { max_runs: 1 }),
    );
    expect(crossOrgClaim.status).toBe(404);

    const claimedProjects = new Map<string, AgentTaskRunClaim>();
    for (let index = 0; index < 2; index += 1) {
      const claim = await claimRun(app, runner.id);
      expect(claim.runs).toHaveLength(1);
      const run = claim.runs[0]!;
      expect([PROJECT, SECOND_PROJECT]).toContain(run.project_id);
      expect(claimedProjects.has(run.project_id)).toBe(false);
      claimedProjects.set(run.project_id, run);
      const projectBase = `/v1/projects/${run.project_id}`;
      const started = await app.request(
        `${projectBase}/runners/${runner.id}/runs/${run.id}/start`,
        runPost(),
      );
      expect(started.status).toBe(200);
    }
    expect([...claimedProjects.keys()].sort()).toEqual([PROJECT, SECOND_PROJECT].sort());
    for (const [projectId, run] of claimedProjects) {
      const completed = await app.request(
        `/v1/projects/${projectId}/runners/${runner.id}/runs/${run.id}/complete`,
        runPost({ result: { text: 'Done' } }),
      );
      expect(completed.status).toBe(200);
    }
    expect(claimedProjects.get(PROJECT)?.task_id).toBe(first.task.id);
    expect(claimedProjects.get(SECOND_PROJECT)?.task_id).toBe(second.task.id);
    expect(await (await app.request(`${BASE}/tasks/${first.task.id}`)).json()).toMatchObject({
      task: { stage: 'review' },
    });
    expect(
      await (await app.request(`${SECOND_BASE}/tasks/${second.task.id}`)).json(),
    ).toMatchObject({ task: { stage: 'review' } });
  });

  it('queues follow-ups while a run is active and starts the next run when it completes', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Initial task');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    expect(
      (await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost()))
        .status,
    ).toBe(200);

    const firstQueued = await app.request(
      `${BASE}/tasks/${task.id}/queued-follow-ups`,
      json('POST', { text: 'Also update the docs' }),
    );
    expect(firstQueued.status).toBe(201);
    const firstBody = (await firstQueued.json()) as {
      task: AgentTask & { queued_follow_ups: AgentTaskQueuedFollowUp[] };
    };
    expect(firstBody.task.queued_follow_ups).toHaveLength(1);
    const followUpId = firstBody.task.queued_follow_ups[0]!.id;
    expect(firstBody.task.queued_follow_ups[0]).toMatchObject({
      body: 'Also update the docs',
      author_type: 'api_key',
      author_id: 'key-test',
    });

    const patched = await app.request(
      `${BASE}/tasks/${task.id}/queued-follow-ups/${followUpId}`,
      json('PATCH', { text: 'Also update the README' }),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      task: {
        queued_follow_ups: [{ id: followUpId, body: 'Also update the README' }],
      },
    });

    const completed = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'First run done', agent_session_id: 'sess-1' } }),
    );
    expect(completed.status).toBe(200);

    const detail = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTaskView;
    };
    expect(detail.task.stage).toBe('queued');
    expect(detail.task.queued_follow_ups).toEqual([]);
    expect(detail.task.latest_run?.id).not.toBe(firstRun.id);
    expect(detail.task.latest_run?.prompt).toContain('Also update the README');
    expect(detail.task.latest_run?.status).toBe('queued');

    const thread = (await (await app.request(`${BASE}/tasks/${task.id}/thread`)).json()) as {
      comments: AgentTaskComment[];
    };
    expect(thread.comments).toHaveLength(1);
    expect(thread.comments[0]).toMatchObject({ kind: 'comment', body: 'Also update the README' });

    const nextClaim = await claimRun(app, runner.id);
    expect(nextClaim.runs[0]?.task_id).toBe(task.id);
    expect(nextClaim.runs[0]?.id).toBe(detail.task.latest_run?.id);
  });

  it('hands the task to a queued agent and resumes the original agent with the intervening context', async () => {
    const app = await createApp(new MemoryAgentTaskStore());
    const { runner: first } = await registerRunner(app, { session_resume: true });
    const { runner: second } = await registerRunner(
      app,
      {
        models: [{ id: 'codex-model', label: 'Codex model', reasoning_efforts: ['high'] }],
        session_resume: true,
      },
      { agent: 'codex' },
    );
    const { runner: remote } = await registerRunner(app, {}, { device_id: 'device-2' });
    const { task } = await createTask(app, first.id, 'Remember this greeting: hi.');
    const taskPath = `${BASE}/tasks/${task.id}`;
    const firstRun = (await claimRun(app, first.id)).runs[0]!;
    const firstPath = `${BASE}/runners/${first.id}/runs/${firstRun.id}`;
    expect((await app.request(`${firstPath}/start`, runPost())).status).toBe(200);
    const wrongDevice = await app.request(
      `${taskPath}/queued-follow-ups`,
      json('POST', {
        text: 'Continue remotely',
        runner_id: remote.id,
      }),
    );
    expect(wrongDevice.status).toBe(409);
    const wrongModel = await app.request(
      `${taskPath}/queued-follow-ups`,
      json('POST', {
        text: 'Continue with an unavailable model',
        runner_id: second.id,
        model: 'sonnet',
      }),
    );
    expect(wrongModel.status).toBe(400);
    const secondSelection = {
      runner_id: second.id,
      model: 'codex-model',
      reasoning_effort: 'high',
    };
    const queued = await app.request(
      `${taskPath}/queued-follow-ups`,
      json('POST', {
        text: 'What did I just say?',
        ...secondSelection,
      }),
    );
    expect(queued.status).toBe(201);
    expect(await queued.json()).toMatchObject({
      task: {
        latest_run: { id: firstRun.id, status: 'running' },
        queued_follow_ups: [{ selection: secondSelection }],
      },
    });
    expect(
      (
        await app.request(
          `${firstPath}/messages`,
          runPost({
            messages: [
              { seq: 1, kind: 'text', payload: { text: 'Hi! Happy to help.' } },
              { seq: 2, kind: 'thinking', payload: { text: 'Private reasoning' } },
              { seq: 3, kind: 'tool_result', payload: { text: 'Raw tool output' } },
            ],
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(
          `${firstPath}/complete`,
          runPost({
            result: {
              agent_session_id: 'claude-native',
              base_commit: 'a'.repeat(40),
              head_commit: 'b'.repeat(40),
            },
          }),
        )
      ).status,
    ).toBe(200);

    expect((await claimRun(app, first.id)).runs).toEqual([]);
    const secondRun = (await claimRun(app, second.id)).runs[0]!;
    expect(secondRun).toMatchObject({
      task_id: task.id,
      agent: 'codex',
      ...secondSelection,
      resume_agent_session_id: null,
    });
    expect(secondRun.prompt).toContain('Remember this greeting: hi.');
    expect(secondRun.prompt).toContain('claude reply: Hi! Happy to help.');
    expect(secondRun.prompt).toContain('Last confirmed progress: commit bbbbbbbbbbbb.');
    expect(secondRun.prompt).toContain('Current request:\n- Team comment: What did I just say?');
    expect(secondRun.prompt).not.toMatch(/Private reasoning|Raw tool output/);
    const secondPath = `${BASE}/runners/${second.id}/runs/${secondRun.id}`;
    expect((await app.request(`${secondPath}/start`, runPost())).status).toBe(200);
    expect(
      (
        await app.request(
          `${secondPath}/complete`,
          runPost({
            result: { text: 'You said hi.', agent_session_id: 'codex-native' },
          }),
        )
      ).status,
    ).toBe(200);

    const form = new FormData();
    form.set('feedback', 'Expand on that.');
    form.set('runner_id', first.id);
    const response = await app.request(`${taskPath}/request-changes`, {
      method: 'POST',
      body: form,
    });
    expect(response.status).toBe(200);
    const returned = (await claimRun(app, first.id)).runs[0]!;
    expect(returned).toMatchObject({
      task_id: task.id,
      agent: 'claude',
      resume_agent_session_id: 'claude-native',
    });
    expect(returned.prompt).toContain('codex reply: You said hi.');
    expect(returned.prompt).toContain('Current request:\n- Requested changes: Expand on that.');
    expect(returned.prompt).not.toContain('Hi! Happy to help.');
  });

  it('edits, removes, and starts queued follow-ups and blocks accepting with a pending queue', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Queue behavior');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());

    const created = (await (
      await app.request(
        `${BASE}/tasks/${task.id}/queued-follow-ups`,
        json('POST', { text: 'First queued follow-up' }),
      )
    ).json()) as { task: AgentTask & { queued_follow_ups: AgentTaskQueuedFollowUp[] } };
    const firstId = created.task.queued_follow_ups[0]!.id;
    await app.request(
      `${BASE}/tasks/${task.id}/queued-follow-ups`,
      json('POST', { text: 'Second queued follow-up' }),
    );

    const removed = await app.request(`${BASE}/tasks/${task.id}/queued-follow-ups/${firstId}`, {
      method: 'DELETE',
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      task: { queued_follow_ups: [{ body: 'Second queued follow-up' }] },
    });
    expect(
      (
        await app.request(`${BASE}/tasks/${task.id}/queued-follow-ups/${firstId}`, {
          method: 'DELETE',
        })
      ).status,
    ).toBe(404);

    const failed = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/fail`,
      runPost({ failure_reason: 'agent_error', error: 'Stopped' }),
    );
    expect(failed.status).toBe(200);
    const afterFail = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTaskView;
    };
    expect(afterFail.task.stage).toBe('needs_input');
    expect(afterFail.task.queued_follow_ups).toHaveLength(1);

    const remainingId = afterFail.task.queued_follow_ups[0]!.id;
    const ranNow = await app.request(
      `${BASE}/tasks/${task.id}/queued-follow-ups/${remainingId}/run`,
      json('POST', {}),
    );
    expect(ranNow.status).toBe(200);
    const ranBody = (await ranNow.json()) as { task: AgentTaskView };
    expect(ranBody.task.stage).toBe('queued');
    expect(ranBody.task.queued_follow_ups).toEqual([]);
    expect(ranBody.task.latest_run?.prompt).toContain('Second queued follow-up');

    // An item inserted directly while the task idles in review blocks accept.
    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/complete`,
      runPost({ result: { text: 'Done' } }),
    );
    await store.addQueuedFollowUp({
      projectId: PROJECT,
      taskId: task.id,
      authorType: 'user',
      authorId: 'user-1',
      body: 'Leftover queue',
      now: 10_000,
    });
    const blockedAccept = await app.request(`${BASE}/tasks/${task.id}/accept`, json('POST', {}));
    expect(blockedAccept.status).toBe(409);
    expect((await blockedAccept.json()) as unknown).toMatchObject({
      error: { code: 'TASK_HAS_QUEUED_FOLLOW_UPS' },
    });
    expect(
      (
        await app.request(
          `${BASE}/tasks/${task.id}/queued-follow-ups`,
          json('POST', { text: 'Late' }),
        )
      ).status,
    ).toBe(409);
  });

  it('continues accepted and canceled tasks with a new run', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Closed task');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'Done' } }),
    );
    expect((await app.request(`${BASE}/tasks/${task.id}/accept`, json('POST', {}))).status).toBe(
      200,
    );

    const continued = await app.request(
      `${BASE}/tasks/${task.id}/continue`,
      json('POST', { note: 'One more pass' }),
    );
    expect(continued.status).toBe(200);
    expect(await continued.json()).toMatchObject({
      task: {
        stage: 'queued',
        accepted_at: null,
        accepted_by_type: null,
        accepted_by_id: null,
        latest_run: { prompt: expect.stringContaining('One more pass') },
      },
    });

    const { task: canceledTask } = await createTask(app, runner.id, 'Cancel me');
    await app.request(`${BASE}/tasks/${canceledTask.id}/cancel`, json('POST', {}));
    const reopened = await app.request(
      `${BASE}/tasks/${canceledTask.id}/continue`,
      json('POST', {}),
    );
    expect(reopened.status).toBe(200);
    expect(await reopened.json()).toMatchObject({ task: { stage: 'queued' } });
  });

  it('searches prompts, comments, and answers and paginates with an opaque cursor', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task: first } = await createTask(app, runner.id, 'Fix login redirect');
    const { task: second } = await createTask(app, runner.id, 'Update docs');
    const { task: third } = await createTask(app, runner.id, 'Refactor billing');
    await app.request(
      `${BASE}/tasks/${second.id}/comments`,
      json('POST', { body: 'Mention the OAuth callback' }),
    );

    const pageOne = await app.request(`${BASE}/tasks?limit=2`);
    expect(pageOne.status).toBe(200);
    const pageOneBody = (await pageOne.json()) as {
      tasks: AgentTask[];
      next_cursor: string | null;
    };
    expect(pageOneBody.tasks).toHaveLength(2);
    expect(pageOneBody.next_cursor).toBeTruthy();
    const pageTwo = await app.request(
      `${BASE}/tasks?limit=2&cursor=${encodeURIComponent(pageOneBody.next_cursor!)}`,
    );
    const pageTwoBody = (await pageTwo.json()) as {
      tasks: AgentTask[];
      next_cursor: string | null;
    };
    expect(pageTwoBody.next_cursor).toBeNull();
    expect([...pageOneBody.tasks, ...pageTwoBody.tasks].map((task) => task.id).sort()).toEqual(
      [first.id, second.id, third.id].sort(),
    );

    const promptSearch = (await (
      await app.request(`${BASE}/tasks?query=${encodeURIComponent('billing')}`)
    ).json()) as { tasks: AgentTask[] };
    expect(promptSearch.tasks.map((task) => task.id)).toEqual([third.id]);

    const commentSearch = (await (
      await app.request(`${BASE}/tasks?query=${encodeURIComponent('oauth callback')}`)
    ).json()) as { tasks: AgentTask[] };
    expect(commentSearch.tasks.map((task) => task.id)).toEqual([second.id]);

    expect((await app.request(`${BASE}/tasks?cursor=not-a-cursor`)).status).toBe(400);
    expect(
      (await app.request(`${BASE}/tasks?query=${encodeURIComponent('x'.repeat(201))}`)).status,
    ).toBe(400);
  });

  it('returns messages across every run for the continuous timeline', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Timeline task');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, runPost());
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attempt: 1,
        messages: [
          { seq: 1, kind: 'text', payload: { text: 'Run one first' } },
          { seq: 2, kind: 'text', payload: { text: 'Run one second' } },
        ],
      }),
    });
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      runPost({ result: { text: 'Run one done' } }),
    );
    const changes = await app.request(
      `${BASE}/tasks/${task.id}/request-changes`,
      json('POST', { feedback: 'Try again' }),
    );
    expect(changes.status).toBe(200);
    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, runPost());
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        attempt: 1,
        messages: [{ seq: 1, kind: 'text', payload: { text: 'Run two first' } }],
      }),
    });

    const all = await app.request(`${BASE}/tasks/${task.id}/messages?all_runs=true`);
    expect(all.status).toBe(200);
    const allBody = (await all.json()) as { messages: AgentTaskMessage[] };
    expect(allBody.messages.map((message) => `${message.run_id}:${message.seq}`)).toEqual([
      `${firstRun.id}:1`,
      `${firstRun.id}:2`,
      `${secondRun.id}:1`,
    ]);
    const limited = await app.request(`${BASE}/tasks/${task.id}/messages?all_runs=true&limit=2`);
    expect(
      ((await limited.json()) as { messages: AgentTaskMessage[] }).messages.map(
        (m) => m.payload['text'],
      ),
    ).toEqual(['Run one second', 'Run two first']);
    expect(
      (await app.request(`${BASE}/tasks/${task.id}/messages?all_runs=true&run_id=${firstRun.id}`))
        .status,
    ).toBe(400);
  });

  it('exposes liveness through taskRunnerView', () => {
    const runner: TaskRunner = {
      id: 'atrt_1',
      organization_id: ORG,
      device_id: 'device-1',
      device_name: 'mac',
      agent: 'claude',
      agent_version: null,
      status: 'online',
      capabilities: {
        models: [],
        model_discovery: { source: 'fallback', reason: 'Not supported.' },
      },
      accepting_tasks: true,
      launch_profile: { command: null, arguments: [] },
      credential_key_id: 'key-test',
      agent_credential_key_id: 'key-test',
      disconnected_at: null,
      max_concurrent_tasks: 1,
      wake_seq: 0,
      last_seen_at: 1_000,
      created_at: 1_000,
      updated_at: 1_000,
    };
    expect(taskRunnerView(runner, 2_000).online).toBe(true);
    expect(taskRunnerView(runner, 1_000_000).online).toBe(false);
  });
});
