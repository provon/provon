import {
  AGENT_TASK_CLAIM_WAIT_MAX_MS,
  AGENT_TASK_LEASE_MS,
  AGENT_TASK_STATUS_GROUP_STAGES,
  MAX_AGENT_TASK_QUEUED_FOLLOW_UPS,
  TASK_RUNNER_CHECK_HEARTBEAT_INTERVAL_MS,
  TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
  agentTaskRunAgentSessionId,
  buildAgentTaskRunPrompt,
  isAgentTaskActiveRunStatus,
  isAgentTaskClosed,
  isTaskRunnerOnline,
  taskRunnerView,
  validateAgentTaskSelection,
  type AgentTask,
  type AgentTaskAttachment,
  type AgentTaskComment,
  type AgentTaskContextRef,
  type AgentTaskMessage,
  type AgentTaskMessageKind,
  type AgentTaskQuestion,
  type AgentTaskQueuedFollowUp,
  type AgentTaskRun,
  type AgentTaskRunClaim,
  type AgentTaskRunContinuation,
  type AgentTaskStatusGroup,
  type AgentTaskStore,
  type AgentTaskView,
  type DisconnectTaskRunnersResult,
  type EnqueueAgentTaskRunInput,
  type TaskAttention,
  type TaskRunner,
  type TaskRunnerCapabilities,
  type TaskRunnerCheck,
  type TaskRunnerCheckResult,
  type TaskRunnerLaunchProfile,
  type TaskRunnerPresence,
  type TaskRunnerView,
  type TaskRunSelection,
  type TaskSourceFolder,
  type TaskSourceFolders,
} from '@provon/tasks/tasks';
import { deriveTaskAttention, taskRunProgress } from '@provon/tasks/task-attention';
import { validateTaskRunnerLaunchArguments } from '@provon/agent-catalog';
import type { BlobBody, BlobStore } from '@provon/observability/blob-store';
import { createAgentTaskAttachmentId } from '@provon/tasks/task-ids';
import { taskAttachmentBlobKey, validateTaskImages, type TaskImageInput } from './task-images.js';
import type { TaskQuestionResponder } from './question-responder.js';
import { inboxActivityExcerpt, inboxCommentRecipients } from '@provon/inbox/inbox-activities';
import type { InboxMemberDirectory } from '@provon/inbox/inbox-members';
import type { InboxStore } from '@provon/inbox/inbox-store';

/** Domain error mapped by the route module onto a JSON error response. */
export class TaskError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'TaskError';
  }
}

/** Who acted on a task: the authenticated user, API key, or runner. */
export interface TaskActor {
  type: string;
  id: string;
}

export interface RegisterTaskRunnerCommand {
  organizationId: string;
  deviceId: string;
  deviceName: string;
  agent: string;
  agentVersion: string | null;
  capabilities: TaskRunnerCapabilities;
  credentialKeyId: string;
  agentCredentialKeyId: string | null;
}

export interface CreateAgentTaskCommand {
  projectId: string;
  runnerId: string;
  actorType: string;
  actorId: string;
  prompt: string;
  model: string | null;
  reasoningEffort: string | null;
  contextRefs: AgentTaskContextRef[];
  images?: readonly TaskImageInput[];
}

export interface ClaimAgentTaskRunsCommand {
  organizationId: string;
  runnerId: string;
  maxRuns: number;
  waitMs: number;
  sinceWakeSeq: number | null;
  heldRunIds: string[] | null;
}

export interface ClaimedAgentTaskRuns {
  runs: AgentTaskRunClaim[];
  wakeSeq: number;
}

export interface ReportAgentTaskMessagesCommand {
  projectId: string;
  runnerId: string;
  runId: string;
  attempt: number;
  messages: readonly {
    seq: number;
    kind: AgentTaskMessageKind;
    payload: Record<string, unknown>;
  }[];
}

export interface TaskServiceOptions {
  store: AgentTaskStore;
  /** Blob storage for task image attachments; absent rejects image uploads. */
  blobStore?: BlobStore;
  /** Question-answering bridge; absent keeps every question waiting for a person. */
  questionResponder?: TaskQuestionResponder;
  /** Records mention, reply, and follow-up comment activity for member inboxes. */
  inboxStore?: InboxStore;
  /** Resolves project members addressed by mentions and replies. */
  memberDirectory?: InboxMemberDirectory;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Application service for task runners, work items, runs, team comments and
 * questions. Keeps the claim loop, ownership checks, stage transitions and
 * follow-up prompt assembly out of the route module; the store owns atomic row
 * transitions.
 */
export class TaskService {
  private readonly store: AgentTaskStore;
  private readonly blobStore?: BlobStore;
  private readonly questionResponder?: TaskQuestionResponder;
  private readonly inboxStore?: InboxStore;
  private readonly memberDirectory?: InboxMemberDirectory;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: TaskServiceOptions) {
    this.store = options.store;
    this.blobStore = options.blobStore;
    this.questionResponder = options.questionResponder;
    this.inboxStore = options.inboxStore;
    this.memberDirectory = options.memberDirectory;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleepFor;
  }

  async registerRunner(command: RegisterTaskRunnerCommand): Promise<TaskRunnerView> {
    const now = this.now();
    const runner = await this.store.registerRunner({
      organizationId: command.organizationId,
      deviceId: command.deviceId,
      deviceName: command.deviceName,
      agent: command.agent,
      agentVersion: command.agentVersion,
      capabilities: command.capabilities,
      credentialKeyId: command.credentialKeyId,
      agentCredentialKeyId: command.agentCredentialKeyId,
      now,
    });
    return this.viewForRunner(runner, now);
  }

  async heartbeatRunner(
    organizationId: string,
    runnerId: string,
  ): Promise<{
    runner: TaskRunnerView;
    cancelRunIds: string[];
    check: TaskRunnerCheck | null;
    nextHeartbeatMs: number;
  }> {
    const now = this.now();
    const result = await this.store.heartbeatRunner(organizationId, runnerId, now);
    if (!result) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    return {
      runner: await this.viewForRunner(result.runner, now),
      cancelRunIds: result.cancelRunIds,
      check: result.check,
      nextHeartbeatMs: result.check
        ? TASK_RUNNER_CHECK_HEARTBEAT_INTERVAL_MS
        : TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
    };
  }

  async deregisterRunner(organizationId: string, runnerId: string): Promise<void> {
    const runner = await this.store.getRunner(organizationId, runnerId);
    if (!runner) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    await this.store.markRunnerOffline(organizationId, runnerId, this.now());
  }

  async listRunners(organizationId: string): Promise<TaskRunnerView[]> {
    const runners = await this.store.listRunners(organizationId);
    return this.viewsForRunners(runners);
  }

  /** Organization runners available to work on tasks in a project. */
  async listRunnersForProject(projectId: string): Promise<TaskRunnerView[]> {
    const runners = await this.store.listRunnersForProject(projectId);
    const firstRunner = runners[0];
    if (!firstRunner) return [];
    const disabled = new Set(
      await this.store.listDisabledAgentProviders(firstRunner.organization_id),
    );
    return this.viewsForRunners(runners.filter((runner) => !disabled.has(runner.agent)));
  }

  async updateRunnerAcceptingTasks(
    organizationId: string,
    runnerId: string,
    acceptingTasks: boolean,
  ): Promise<TaskRunnerView> {
    const updated = await this.store.updateRunnerAcceptingTasks(
      organizationId,
      runnerId,
      acceptingTasks,
      this.now(),
    );
    if (!updated) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    return this.viewForRunner(updated);
  }

  async updateRunnerLaunchProfile(
    organizationId: string,
    runnerId: string,
    launchProfile: TaskRunnerLaunchProfile,
  ): Promise<TaskRunnerView> {
    const runner = await this.store.getRunner(organizationId, runnerId);
    if (!runner || runner.disconnected_at !== null) {
      throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    }
    const reserved = validateTaskRunnerLaunchArguments(runner.agent, launchProfile.arguments);
    if (reserved) throw new TaskError(400, 'RESERVED_LAUNCH_ARGUMENT', reserved);
    const updated = await this.store.updateRunnerLaunchProfile(
      organizationId,
      runnerId,
      launchProfile,
      this.now(),
    );
    if (!updated) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    return this.viewForRunner(updated);
  }

  async requestRunnerCheck(organizationId: string, runnerId: string): Promise<TaskRunnerCheck> {
    const check = await this.store.requestRunnerCheck(organizationId, runnerId, this.now());
    if (!check) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    return check;
  }

  async finishRunnerCheck(input: {
    organizationId: string;
    runnerId: string;
    checkId: string;
    result: TaskRunnerCheckResult | null;
    error: string | null;
  }): Promise<TaskRunnerCheck> {
    const check = await this.store.finishRunnerCheck({ ...input, now: this.now() });
    if (!check) {
      throw new TaskError(409, 'RUNNER_CHECK_NOT_RUNNING', 'This runner check is not running.');
    }
    return check;
  }

  async disconnectRunnersForDevice(
    organizationId: string,
    deviceId: string,
  ): Promise<DisconnectTaskRunnersResult> {
    return this.store.disconnectRunnersForDevice(organizationId, deviceId, this.now());
  }

  private async viewForRunner(runner: TaskRunner, now = this.now()): Promise<TaskRunnerView> {
    const latest = await this.store.listLatestRunnerChecks(runner.organization_id, [runner.id]);
    return taskRunnerView(runner, now, latest[0] ?? null);
  }

  private async viewsForRunners(runners: readonly TaskRunner[]): Promise<TaskRunnerView[]> {
    if (runners.length === 0) return [];
    const now = this.now();
    const organizationId = runners[0]!.organization_id;
    const checks = await this.store.listLatestRunnerChecks(
      organizationId,
      runners.map((runner) => runner.id),
    );
    const latestByRunner = new Map(checks.map((check) => [check.runner_id, check]));
    return runners.map((runner) =>
      taskRunnerView(runner, now, latestByRunner.get(runner.id) ?? null),
    );
  }

  private async assertAgentProviderEnabled(runner: TaskRunner): Promise<void> {
    const disabled = await this.store.listDisabledAgentProviders(runner.organization_id);
    if (disabled.includes(runner.agent)) {
      throw new TaskError(
        409,
        'AGENT_PROVIDER_DISABLED',
        'This agent provider is disabled for task dispatch.',
      );
    }
  }

  listTaskSourceFolders(projectId: string): Promise<TaskSourceFolders[]> {
    return this.store.listTaskSourceFolders(projectId);
  }

  async setTaskSourceFolders(
    projectId: string,
    deviceId: string,
    folders: TaskSourceFolder[],
  ): Promise<TaskSourceFolders> {
    const runners = await this.store.listRunnersForProject(projectId);
    if (!runners.some((runner) => runner.device_id === deviceId)) {
      throw new TaskError(
        404,
        'TASK_DEVICE_NOT_FOUND',
        'No task runner is registered for this computer.',
      );
    }
    return this.store.setTaskSourceFolders(projectId, deviceId, folders, this.now());
  }

  async createTask(command: CreateAgentTaskCommand): Promise<AgentTaskView> {
    const runner = await this.store.getRunnerForProject(command.projectId, command.runnerId);
    if (!runner || runner.disconnected_at !== null) {
      throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    }
    if (!runner.accepting_tasks) {
      throw new TaskError(409, 'RUNNER_NOT_ACCEPTING_TASKS', 'This task runner is paused.');
    }
    await this.assertAgentProviderEnabled(runner);
    const selectionError = validateAgentTaskSelection(runner, {
      model: command.model,
      reasoningEffort: command.reasoningEffort,
    });
    if (selectionError) throw new TaskError(400, 'INVALID_MODEL_SELECTION', selectionError);
    const bindings = await this.store.listTaskSourceFolders(command.projectId);
    const binding = bindings.find((candidate) => candidate.device_id === runner.device_id);
    const images = command.images ?? [];
    const invalid = validateTaskImages(images);
    if (invalid) throw new TaskError(invalid.status, invalid.code, invalid.message);
    const now = this.now();
    const { attachments, blobKeys } = await this.storeTaskImages(command.projectId, now, images);
    try {
      const { task, run } = await this.store.createTask({
        projectId: command.projectId,
        runnerId: command.runnerId,
        agent: runner.agent,
        createdByType: command.actorType,
        createdById: command.actorId,
        prompt: command.prompt,
        attachments,
        model: command.model,
        reasoningEffort: command.reasoningEffort,
        contextRefs: command.contextRefs,
        sourceFolders: binding?.folders ?? [],
        now,
      });
      return {
        ...task,
        latest_run: run,
        open_question: null,
        queued_follow_ups: [],
        attention: deriveTaskAttention({
          task: {
            stage: task.stage,
            updated_at: task.updated_at,
            latest_run: run,
            open_question: null,
          },
          runner: taskRunnerPresence(runner, now),
        }),
      };
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
  }

  async listTasks(
    projectId: string,
    options: {
      status: AgentTaskStatusGroup | null;
      limit: number;
      query?: string | null;
      cursor?: string | null;
    },
  ): Promise<{ tasks: AgentTaskView[]; nextCursor: string | null }> {
    await this.store.reconcileProjectTasks(projectId, this.now());
    const page = await this.store.listTaskPage(projectId, {
      ...(options.status ? { stages: AGENT_TASK_STATUS_GROUP_STAGES[options.status] } : {}),
      limit: options.limit,
      ...(options.query ? { query: options.query } : {}),
      ...(options.cursor ? { cursor: options.cursor } : {}),
    });
    return { tasks: await this.viewsFor(page.tasks), nextCursor: page.nextCursor };
  }

  async getTask(projectId: string, taskId: string): Promise<AgentTaskView> {
    await this.store.reconcileProjectTasks(projectId, this.now());
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return this.viewFor(task);
  }

  async listRuns(projectId: string, taskId: string): Promise<AgentTaskRun[]> {
    await this.requireTask(projectId, taskId);
    return this.store.listRuns(projectId, taskId);
  }

  async getRun(projectId: string, taskId: string, runId: string): Promise<AgentTaskRun> {
    const run = await this.store.getRun(projectId, runId);
    if (!run || run.task_id !== taskId) {
      throw new TaskError(404, 'TASK_RUN_NOT_FOUND', 'Task run not found.');
    }
    return run;
  }

  async listThread(
    projectId: string,
    taskId: string,
  ): Promise<{ comments: AgentTaskComment[]; questions: AgentTaskQuestion[] }> {
    await this.requireTask(projectId, taskId);
    const [comments, questions] = await Promise.all([
      this.store.listComments(projectId, taskId),
      this.store.listQuestions(projectId, taskId),
    ]);
    return { comments, questions };
  }

  /** Messages of one run; without `runId`, the newest run of the task. */
  async listMessages(
    projectId: string,
    taskId: string,
    options: { runId: string | null; afterSeq: number; limit: number; allRuns?: boolean },
  ): Promise<AgentTaskMessage[]> {
    await this.requireTask(projectId, taskId);
    if (options.allRuns) {
      return this.store.listTaskMessages(projectId, taskId, { limit: options.limit });
    }
    const runs = await this.store.listRuns(projectId, taskId);
    if (runs.length === 0) return [];
    const run = options.runId
      ? runs.find((candidate) => candidate.id === options.runId)
      : runs[runs.length - 1];
    if (!run) throw new TaskError(404, 'TASK_RUN_NOT_FOUND', 'Task run not found.');
    return this.store.listMessages(projectId, run.id, {
      afterSeq: options.afterSeq,
      limit: options.limit,
    });
  }

  async addComment(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    body: string,
    images: readonly TaskImageInput[] = [],
    replyToCommentId: string | null = null,
  ): Promise<{ comment: AgentTaskComment; task: AgentTaskView }> {
    const task = await this.getTask(projectId, taskId);
    if (replyToCommentId) {
      const comments = await this.store.listComments(projectId, taskId);
      if (!comments.some((candidate) => candidate.id === replyToCommentId)) {
        throw new TaskError(
          400,
          'REPLY_TARGET_NOT_FOUND',
          'The comment being replied to was not found.',
        );
      }
    }
    const now = this.now();
    const invalid = validateTaskImages(images);
    if (invalid) throw new TaskError(invalid.status, invalid.code, invalid.message);
    const { attachments, blobKeys } = await this.storeTaskImages(projectId, now, images);
    let comment: AgentTaskComment | null;
    try {
      comment = await this.store.addComment({
        projectId,
        taskId,
        kind: 'comment',
        authorType: actor.type,
        authorId: actor.id,
        body,
        attachments,
        replyToCommentId,
        now,
      });
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
    if (!comment) {
      await this.deleteTaskImages(blobKeys);
      throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    }
    await this.recordCommentNotifications(task, comment);
    return { comment, task: await this.getTask(projectId, taskId) };
  }

  async getTaskAttachment(
    projectId: string,
    taskId: string,
    attachmentId: string,
  ): Promise<{ attachment: AgentTaskAttachment; body: BlobBody }> {
    const task = await this.getTask(projectId, taskId);
    for (const attachment of task.attachments) {
      if (attachment.id === attachmentId) {
        return this.readTaskAttachment(projectId, task.created_at, attachment);
      }
    }
    const [comments, questions] = await Promise.all([
      this.store.listComments(projectId, taskId),
      this.store.listQuestions(projectId, taskId),
    ]);
    for (const comment of comments) {
      const attachment = comment.attachments.find((candidate) => candidate.id === attachmentId);
      if (attachment) {
        return this.readTaskAttachment(projectId, comment.created_at, attachment);
      }
    }
    for (const question of questions) {
      const attachment = question.answer_attachments.find(
        (candidate) => candidate.id === attachmentId,
      );
      if (attachment && question.answered_at !== null) {
        return this.readTaskAttachment(projectId, question.answered_at, attachment);
      }
    }
    const queued = await this.store.listQueuedFollowUps(projectId, taskId);
    for (const followUp of queued) {
      const attachment = followUp.attachments.find((candidate) => candidate.id === attachmentId);
      if (attachment) {
        return this.readTaskAttachment(projectId, followUp.created_at, attachment);
      }
    }
    throw new TaskError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found.');
  }

  async getRunAttachment(
    projectId: string,
    runnerId: string,
    runId: string,
    attachmentId: string,
  ): Promise<{ attachment: AgentTaskAttachment; body: BlobBody }> {
    const run = await this.requireRunnerRun(projectId, runnerId, runId);
    return this.getTaskAttachment(projectId, run.task_id, attachmentId);
  }

  private async readTaskAttachment(
    projectId: string,
    createdAt: number,
    attachment: AgentTaskAttachment,
  ): Promise<{ attachment: AgentTaskAttachment; body: BlobBody }> {
    const blobStore = this.blobStore;
    if (!blobStore) {
      throw new TaskError(
        503,
        'IMAGE_STORAGE_UNAVAILABLE',
        'Image uploads are not configured for this deployment.',
      );
    }
    const key = taskAttachmentBlobKey({
      projectId,
      createdAt,
      attachmentId: attachment.id,
    });
    const body = await blobStore.get(key);
    if (body === null) {
      throw new TaskError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found.');
    }
    return { attachment, body };
  }

  private async storeTaskImages(
    projectId: string,
    now: number,
    images: readonly TaskImageInput[],
  ): Promise<{ attachments: AgentTaskAttachment[]; blobKeys: string[] }> {
    if (images.length === 0) return { attachments: [], blobKeys: [] };
    const blobStore = this.blobStore;
    if (!blobStore) {
      throw new TaskError(
        503,
        'IMAGE_STORAGE_UNAVAILABLE',
        'Image uploads are not configured for this deployment.',
      );
    }
    const attachments: AgentTaskAttachment[] = [];
    const blobKeys: string[] = [];
    try {
      for (const image of images) {
        const id = createAgentTaskAttachmentId();
        const key = taskAttachmentBlobKey({ projectId, createdAt: now, attachmentId: id });
        await blobStore.put({ key, body: image.bytes });
        blobKeys.push(key);
        attachments.push({
          id,
          kind: 'image',
          mime_type: image.mimeType.toLowerCase(),
          size_bytes: image.bytes.byteLength,
          filename: image.filename,
        });
      }
      return { attachments, blobKeys };
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
  }

  private async deleteTaskImages(keys: readonly string[]): Promise<void> {
    if (!this.blobStore?.delete) return;
    for (const key of keys) {
      await this.blobStore.delete(key).catch(() => undefined);
    }
  }

  async acceptTask(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    comment: string | null,
  ): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    if (task.stage !== 'review') {
      throw new TaskError(409, 'TASK_NOT_IN_REVIEW', 'Only a task in review can be accepted.');
    }
    const queued = await this.store.listQueuedFollowUps(projectId, taskId);
    if (queued.length > 0) {
      throw new TaskError(
        409,
        'TASK_HAS_QUEUED_FOLLOW_UPS',
        'Run or remove queued follow-ups before accepting.',
      );
    }
    const result = await this.store.acceptTask({
      projectId,
      taskId,
      actorType: actor.type,
      actorId: actor.id,
      comment,
      now: this.now(),
    });
    if (!result) {
      throw new TaskError(409, 'TASK_NOT_IN_REVIEW', 'Only a task in review can be accepted.');
    }
    await this.recordCommentNotifications(result.task, result.comment);
    return this.viewFor(result.task);
  }

  async requestChanges(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    feedback: string,
    images: readonly TaskImageInput[] = [],
    selection?: TaskRunSelection,
  ): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    if (task.stage !== 'review') {
      throw new TaskError(
        409,
        'TASK_NOT_IN_REVIEW',
        'Only a task in review can receive requested changes.',
      );
    }
    const latest = await this.latestRun(task);
    if (!latest) throw new TaskError(409, 'TASK_HAS_NO_RUNS', 'Task has no runs to follow up.');
    const invalid = validateTaskImages(images);
    if (invalid) throw new TaskError(invalid.status, invalid.code, invalid.message);
    const now = this.now();
    const { attachments, blobKeys } = await this.storeTaskImages(projectId, now, images);
    let result: NonNullable<Awaited<ReturnType<AgentTaskStore['enqueueRun']>>>;
    try {
      const pendingComment: AgentTaskComment = {
        id: 'pending',
        task_id: taskId,
        kind: 'rejection',
        author_type: actor.type,
        author_id: actor.id,
        body: feedback,
        attachments,
        reply_to_comment_id: null,
        created_at: now,
      };
      const run = await this.planContinuation({
        task,
        pendingComment,
        latest: latest,
        kind: 'follow_up',
        selection: selection,
      });
      const enqueued = await this.store.enqueueRun({
        projectId,
        taskId,
        expectedStage: 'review',
        comment: {
          kind: 'rejection',
          authorType: actor.type,
          authorId: actor.id,
          body: feedback,
          attachments,
        },
        run,
        now,
      });
      if (!enqueued) {
        throw new TaskError(
          409,
          'TASK_NOT_IN_REVIEW',
          'Only a task in review can receive requested changes.',
        );
      }
      result = enqueued;
      await this.recordCommentNotifications(result.task, result.comment);
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
    return this.viewFor(result.task);
  }

  async answerQuestion(
    projectId: string,
    taskId: string,
    questionId: string,
    actor: TaskActor,
    answer: string,
    images: readonly TaskImageInput[] = [],
    options: { notifyQuestionResponder?: boolean; selection?: TaskRunSelection | undefined } = {},
  ): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    const questions = await this.store.listQuestions(projectId, taskId);
    const question = questions.find((candidate) => candidate.id === questionId);
    if (!question) throw new TaskError(404, 'TASK_QUESTION_NOT_FOUND', 'Task question not found.');
    if (question.status !== 'open' || task.stage !== 'needs_input') {
      throw new TaskError(
        409,
        'TASK_QUESTION_NOT_OPEN',
        'This question is no longer waiting for an answer.',
      );
    }
    const latest = await this.latestRun(task);
    if (!latest) throw new TaskError(409, 'TASK_HAS_NO_RUNS', 'Task has no runs to follow up.');
    const invalid = validateTaskImages(images);
    if (invalid) throw new TaskError(invalid.status, invalid.code, invalid.message);
    const now = this.now();
    const { attachments, blobKeys } = await this.storeTaskImages(projectId, now, images);
    let result: Awaited<ReturnType<AgentTaskStore['answerQuestion']>>;
    try {
      const answeredQuestion: AgentTaskQuestion = {
        ...question,
        status: 'answered',
        answer,
        answer_attachments: attachments,
        answered_by_type: actor.type,
        answered_by_id: actor.id,
        answered_at: now,
      };
      const run = await this.planContinuation({
        task,
        pendingAnsweredQuestion: answeredQuestion,
        latest: latest,
        kind: 'follow_up',
        selection: options.selection,
      });
      result = await this.store.answerQuestion({
        projectId,
        taskId,
        questionId,
        answer,
        attachments,
        answeredByType: actor.type,
        answeredById: actor.id,
        run,
        now,
      });
      if (!result) {
        throw new TaskError(
          409,
          'TASK_QUESTION_NOT_OPEN',
          'This question is no longer waiting for an answer.',
        );
      }
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
    if (answer.trim() && options.notifyQuestionResponder !== false && this.questionResponder) {
      try {
        await this.questionResponder.recordHumanAnswer({
          projectId,
          task: result.task,
          question: result.question,
          answer,
          actor: { type: actor.type, id: actor.id },
        });
      } catch (error) {
        console.error('[tasks] question answer write-back failed', error);
      }
    }
    return this.viewFor(result.task);
  }

  async continueTask(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    note: string | null,
    images: readonly TaskImageInput[] = [],
    selection?: TaskRunSelection,
  ): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    const continuable =
      task.stage === 'needs_input' || task.stage === 'accepted' || task.stage === 'canceled';
    if (!continuable) {
      throw new TaskError(
        409,
        'TASK_NOT_CONTINUABLE',
        'Only a task waiting on the team or a closed task can continue with a new run.',
      );
    }
    const questions = await this.store.listQuestions(projectId, taskId);
    if (questions.some((question) => question.status === 'open')) {
      throw new TaskError(
        409,
        'TASK_QUESTION_OPEN',
        'Answer the open question before continuing the task.',
      );
    }
    const latest = await this.latestRun(task);
    if (!latest) throw new TaskError(409, 'TASK_HAS_NO_RUNS', 'Task has no runs to follow up.');
    const invalid = validateTaskImages(images);
    if (invalid) throw new TaskError(invalid.status, invalid.code, invalid.message);
    const now = this.now();
    const { attachments, blobKeys } = await this.storeTaskImages(projectId, now, images);
    let result: NonNullable<Awaited<ReturnType<AgentTaskStore['enqueueRun']>>>;
    try {
      const noteText = note ?? '';
      const pendingComment: AgentTaskComment | null =
        noteText.length > 0 || attachments.length > 0
          ? {
              id: 'pending',
              task_id: taskId,
              kind: 'comment',
              author_type: actor.type,
              author_id: actor.id,
              body: noteText,
              attachments,
              reply_to_comment_id: null,
              created_at: now,
            }
          : null;
      const run = await this.planContinuation({
        task,
        pendingComment,
        latest: latest,
        kind: latest.status === 'failed' ? 'resume' : 'follow_up',
        selection: selection,
      });
      const enqueued = await this.store.enqueueRun({
        projectId,
        taskId,
        expectedStage: task.stage,
        comment: pendingComment
          ? {
              kind: 'comment',
              authorType: actor.type,
              authorId: actor.id,
              body: pendingComment.body,
              attachments,
            }
          : null,
        run,
        now,
      });
      if (!enqueued) {
        throw new TaskError(
          409,
          'TASK_NOT_CONTINUABLE',
          'Only a task waiting on the team or a closed task can continue with a new run.',
        );
      }
      result = enqueued;
      await this.recordCommentNotifications(result.task, result.comment);
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
    return this.viewFor(result.task);
  }

  async queueFollowUp(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    text: string,
    images: readonly TaskImageInput[] = [],
    selection?: TaskRunSelection,
  ): Promise<AgentTaskView> {
    const task = await this.requireTask(projectId, taskId);
    if (isAgentTaskClosed(task.stage)) {
      throw new TaskError(
        409,
        'TASK_CLOSED',
        'This task is closed. Continue it to start a new run.',
      );
    }
    if (task.stage !== 'queued' && task.stage !== 'working') {
      throw new TaskError(
        409,
        'TASK_NOT_RUNNING',
        'Follow-ups can be queued while a run is in progress.',
      );
    }
    const latest = await this.latestRun(task);
    if (latest?.cancel_requested_at != null) {
      throw new TaskError(
        409,
        'TASK_CANCELING',
        'The current run is stopping; wait for it to finish.',
      );
    }
    if (selection && latest) await this.runnerForSelection(latest, selection);
    const queued = await this.store.listQueuedFollowUps(projectId, taskId);
    if (queued.length >= MAX_AGENT_TASK_QUEUED_FOLLOW_UPS) {
      throw new TaskError(
        409,
        'TASK_QUEUE_FULL',
        `A task can queue at most ${MAX_AGENT_TASK_QUEUED_FOLLOW_UPS} follow-ups.`,
      );
    }
    const invalid = validateTaskImages(images);
    if (invalid) throw new TaskError(invalid.status, invalid.code, invalid.message);
    const now = this.now();
    const { attachments, blobKeys } = await this.storeTaskImages(projectId, now, images);
    try {
      const followUp = await this.store.addQueuedFollowUp({
        projectId,
        taskId,
        authorType: actor.type,
        authorId: actor.id,
        body: text,
        attachments,
        ...(selection ? { selection } : {}),
        now,
      });
      if (!followUp) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    } catch (error) {
      await this.deleteTaskImages(blobKeys);
      throw error;
    }
    return this.viewFor(await this.requireTask(projectId, taskId));
  }

  async updateQueuedFollowUp(
    projectId: string,
    taskId: string,
    followUpId: string,
    text: string,
  ): Promise<AgentTaskView> {
    await this.requireTask(projectId, taskId);
    const updated = await this.store.updateQueuedFollowUp({
      projectId,
      taskId,
      followUpId,
      body: text,
      now: this.now(),
    });
    if (!updated) {
      throw new TaskError(404, 'TASK_QUEUED_FOLLOW_UP_NOT_FOUND', 'Queued follow-up not found.');
    }
    return this.viewFor(await this.requireTask(projectId, taskId));
  }

  async removeQueuedFollowUp(
    projectId: string,
    taskId: string,
    followUpId: string,
  ): Promise<AgentTaskView> {
    await this.requireTask(projectId, taskId);
    const removed = await this.store.removeQueuedFollowUp(projectId, taskId, followUpId);
    if (!removed) {
      throw new TaskError(404, 'TASK_QUEUED_FOLLOW_UP_NOT_FOUND', 'Queued follow-up not found.');
    }
    return this.viewFor(await this.requireTask(projectId, taskId));
  }

  async runQueuedFollowUpNow(
    projectId: string,
    taskId: string,
    followUpId: string,
  ): Promise<AgentTaskView> {
    const task = await this.requireTask(projectId, taskId);
    if (isAgentTaskClosed(task.stage)) {
      throw new TaskError(
        409,
        'TASK_CLOSED',
        'This task is closed. Continue it to start a new run.',
      );
    }
    const runs = await this.store.listRuns(projectId, taskId);
    if (runs.some((run) => isAgentTaskActiveRunStatus(run.status))) {
      throw new TaskError(
        409,
        'TASK_RUN_ACTIVE',
        'Wait for the current run to finish or stop it first.',
      );
    }
    if (task.stage !== 'review' && task.stage !== 'needs_input') {
      throw new TaskError(
        409,
        'TASK_RUN_ACTIVE',
        'Wait for the current run to finish or stop it first.',
      );
    }
    const questions = await this.store.listQuestions(projectId, taskId);
    if (questions.some((question) => question.status === 'open')) {
      throw new TaskError(
        409,
        'TASK_QUESTION_OPEN',
        'Answer the open question before continuing the task.',
      );
    }
    const latest = runs[runs.length - 1] ?? null;
    if (!latest) throw new TaskError(409, 'TASK_HAS_NO_RUNS', 'Task has no runs to follow up.');
    const queued = await this.store.listQueuedFollowUps(projectId, taskId);
    const item = queued.find((candidate) => candidate.id === followUpId);
    if (!item) {
      throw new TaskError(404, 'TASK_QUEUED_FOLLOW_UP_NOT_FOUND', 'Queued follow-up not found.');
    }
    const now = this.now();
    const pendingComment: AgentTaskComment = {
      id: 'pending',
      task_id: taskId,
      kind: 'comment',
      author_type: item.author_type,
      author_id: item.author_id,
      body: item.body,
      attachments: item.attachments,
      reply_to_comment_id: null,
      created_at: now,
    };
    const run = await this.planContinuation({
      task,
      pendingComment,
      latest: latest,
      kind: 'follow_up',
      selection: item.selection,
    });
    const enqueued = await this.store.enqueueQueuedFollowUp({
      projectId,
      taskId,
      followUpId: item.id,
      expectedStage: task.stage,
      comment: {
        kind: 'comment',
        authorType: item.author_type,
        authorId: item.author_id,
        body: item.body,
        attachments: item.attachments,
      },
      run,
      now,
    });
    if (!enqueued) {
      throw new TaskError(409, 'TASK_NOT_RUNNING', 'This follow-up can no longer run right now.');
    }
    await this.recordCommentNotifications(enqueued.task, enqueued.comment);
    return this.viewFor(await this.requireTask(projectId, taskId));
  }

  async cancelTask(projectId: string, taskId: string): Promise<AgentTaskView> {
    const result = await this.store.requestTaskCancel(projectId, taskId, this.now());
    if (!result) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return this.viewFor(result.task);
  }

  /**
   * Long-poll claim. Repeats the claim attempt until work arrives, the wait
   * budget is spent, or the caller disconnects. When the caller sends
   * `since_wake_seq`, rounds where the runner's wake sequence has not moved
   * skip the queue scan.
   */
  async claimRuns(
    command: ClaimAgentTaskRunsCommand,
    signal?: AbortSignal,
  ): Promise<ClaimedAgentTaskRuns> {
    const waitMs = Math.min(Math.max(command.waitMs, 0), AGENT_TASK_CLAIM_WAIT_MAX_MS);
    const deadline = Date.now() + waitMs;
    await this.store.reconcileOrganizationTasks(command.organizationId, this.now());
    let firstAttempt = true;
    while (true) {
      const runner = await this.store.getRunner(command.organizationId, command.runnerId);
      if (!runner) {
        throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
      }
      if (runner.disconnected_at !== null) {
        throw new TaskError(409, 'RUNNER_DISCONNECTED', 'This task runner was disconnected.');
      }
      if (!runner.accepting_tasks) {
        throw new TaskError(409, 'RUNNER_NOT_ACCEPTING_TASKS', 'This task runner is paused.');
      }
      const shouldAttempt =
        firstAttempt || command.sinceWakeSeq === null || runner.wake_seq !== command.sinceWakeSeq;
      const runs: AgentTaskRunClaim[] = [];
      if (shouldAttempt && command.maxRuns > 0) {
        for (let index = 0; index < command.maxRuns; index += 1) {
          const run = await this.store.claimNextRun({
            organizationId: command.organizationId,
            runnerId: command.runnerId,
            now: this.now(),
            leaseMs: AGENT_TASK_LEASE_MS,
            ...(firstAttempt && index === 0 && command.heldRunIds !== null
              ? { heldRunIds: command.heldRunIds }
              : {}),
          });
          if (!run) break;
          runs.push(run);
        }
      }
      firstAttempt = false;
      if (runs.length > 0 || waitMs === 0 || Date.now() >= deadline || signal?.aborted) {
        return { runs, wakeSeq: runner.wake_seq };
      }
      await this.sleep(500, signal);
    }
  }

  async startRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
  ): Promise<AgentTaskRun> {
    const run = await this.store.markRunRunning(projectId, runnerId, runId, attempt, this.now());
    if (!run)
      throw new TaskError(409, 'TASK_NOT_DISPATCHED', 'Run is not claimable by this runner.');
    return run;
  }

  async reportMessages(command: ReportAgentTaskMessagesCommand): Promise<number> {
    await this.requireActiveRunnerRun(
      command.projectId,
      command.runnerId,
      command.runId,
      command.attempt,
    );
    return this.store.appendMessages(
      command.projectId,
      command.runnerId,
      command.runId,
      command.attempt,
      command.messages.map((message) => ({
        seq: message.seq,
        kind: message.kind,
        payload: message.payload,
        now: this.now(),
      })),
    );
  }

  async completeRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    result: Record<string, unknown>,
  ): Promise<AgentTaskRun> {
    const run = await this.store.completeRun(
      projectId,
      runnerId,
      runId,
      attempt,
      result,
      this.now(),
    );
    if (!run)
      throw new TaskError(409, 'TASK_ATTEMPT_STALE', 'This run attempt is no longer active.');
    await this.continueWithQueuedFollowUp(run);
    return run;
  }

  /**
   * A run finished with follow-ups waiting: turn the oldest queued follow-up
   * into the next run right away instead of parking the task in review.
   */
  private async continueWithQueuedFollowUp(completed: AgentTaskRun): Promise<void> {
    try {
      const task = await this.store.getTask(completed.project_id, completed.task_id);
      if (!task || isAgentTaskClosed(task.stage)) return;
      const queued = await this.store.listQueuedFollowUps(completed.project_id, completed.task_id);
      const next = queued[0];
      if (!next) return;
      const now = this.now();
      const pendingComment: AgentTaskComment = {
        id: 'pending',
        task_id: task.id,
        kind: 'comment',
        author_type: next.author_type,
        author_id: next.author_id,
        body: next.body,
        attachments: next.attachments,
        reply_to_comment_id: null,
        created_at: now,
      };
      const run = await this.planContinuation({
        task,
        pendingComment,
        latest: completed,
        kind: 'follow_up',
        selection: next.selection,
      });
      const enqueued = await this.store.enqueueQueuedFollowUp({
        projectId: task.project_id,
        taskId: task.id,
        followUpId: next.id,
        expectedStage: task.stage,
        comment: {
          kind: 'comment',
          authorType: next.author_type,
          authorId: next.author_id,
          body: next.body,
          attachments: next.attachments,
        },
        run,
        now,
      });
      if (enqueued) await this.recordCommentNotifications(enqueued.task, enqueued.comment);
    } catch (error) {
      console.error('[tasks] queued follow-up auto-run failed', error);
    }
  }

  async failRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    failureReason: string,
    errorMessage: string,
    checkpoint: Record<string, unknown>,
  ): Promise<AgentTaskRun> {
    const run = await this.store.failRun(
      projectId,
      runnerId,
      runId,
      attempt,
      failureReason,
      errorMessage,
      this.now(),
      checkpoint,
    );
    if (!run)
      throw new TaskError(409, 'TASK_ATTEMPT_STALE', 'This run attempt is no longer active.');
    return run;
  }

  async askRunQuestion(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    text: string,
    result: Record<string, unknown>,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTaskView }> {
    const answered = await this.store.askRunQuestion({
      projectId,
      runnerId,
      runId,
      attempt,
      text,
      result,
      now: this.now(),
    });
    if (!answered) throw new TaskError(409, 'TASK_NOT_ACTIVE', 'Run cannot ask a question.');
    if (this.questionResponder) {
      let auto: { answer: string; actor: TaskActor } | null = null;
      try {
        auto = await this.questionResponder.resolveTaskQuestion({
          projectId,
          task: answered.task,
          question: answered.question,
        });
      } catch (error) {
        console.error('[tasks] question auto-answer failed', error);
      }
      if (auto?.answer.trim()) {
        try {
          const view = await this.answerQuestion(
            projectId,
            answered.task.id,
            answered.question.id,
            auto.actor,
            auto.answer,
            [],
            { notifyQuestionResponder: false },
          );
          const questions = await this.store.listQuestions(projectId, answered.task.id);
          const answeredQuestion = questions.find((entry) => entry.id === answered.question.id) ?? {
            ...answered.question,
            status: 'answered' as const,
            answer: auto.answer,
            answered_by_type: auto.actor.type,
            answered_by_id: auto.actor.id,
          };
          return { run: view.latest_run ?? answered.run, question: answeredQuestion, task: view };
        } catch (error) {
          console.error('[tasks] applying auto answer failed', error);
        }
      }
    }
    return {
      run: answered.run,
      question: answered.question,
      task: await this.viewFor(answered.task),
    };
  }

  async cancelRunAck(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
    checkpoint?: Record<string, unknown>,
  ): Promise<AgentTaskRun> {
    const run = await this.store.cancelRunAck(
      projectId,
      runnerId,
      runId,
      attempt,
      this.now(),
      checkpoint,
    );
    if (!run)
      throw new TaskError(409, 'TASK_ATTEMPT_STALE', 'This run attempt is no longer active.');
    return run;
  }

  private async recordCommentNotifications(
    task: AgentTask,
    comment: AgentTaskComment | null,
  ): Promise<void> {
    if (!comment || !this.inboxStore || !this.memberDirectory) return;
    try {
      const [comments, members] = await Promise.all([
        this.store.listComments(task.project_id, task.id),
        this.memberDirectory.listMembers(task.project_id),
      ]);
      const prior = comments.filter((candidate) => candidate.id !== comment.id);
      const recipients = inboxCommentRecipients({ task, comments: prior, comment, members });
      if (recipients.length === 0) return;
      const excerpt = inboxActivityExcerpt(comment.body);
      await this.inboxStore.recordInboxActivities(
        recipients.map((recipient) => ({
          projectId: task.project_id,
          taskId: task.id,
          commentId: comment.id,
          kind: recipient.kind,
          actorType: comment.author_type,
          actorId: comment.author_id,
          recipientUserId: recipient.userId,
          excerpt,
          createdAt: comment.created_at,
        })),
      );
    } catch (error) {
      console.error('[tasks] inbox comment notification failed', error);
    }
  }

  private async viewsFor(tasks: readonly AgentTask[]): Promise<AgentTaskView[]> {
    if (tasks.length === 0) return [];
    const projectId = tasks[0]!.project_id;
    const taskIds = tasks.map((task) => task.id);
    const now = this.now();
    const [runs, questions, queuedFollowUps] = await Promise.all([
      this.store.listLatestRuns(projectId, taskIds),
      this.store.listOpenQuestions(projectId, taskIds),
      this.store.listQueuedFollowUpsForTasks(projectId, taskIds),
    ]);
    const runners = await Promise.all(
      [...new Set(runs.map((run) => run.runner_id))].map((runnerId) =>
        this.store.getRunnerForProject(projectId, runnerId),
      ),
    );
    const runByTask = new Map(runs.map((run) => [run.task_id, run]));
    const questionByTask = new Map(questions.map((question) => [question.task_id, question]));
    const runnerById = new Map(
      runners.filter((runner) => runner !== null).map((runner) => [runner.id, runner]),
    );
    const queuedByTask = new Map<string, AgentTaskQueuedFollowUp[]>();
    for (const followUp of queuedFollowUps) {
      const list = queuedByTask.get(followUp.task_id) ?? [];
      list.push(followUp);
      queuedByTask.set(followUp.task_id, list);
    }
    return tasks.map((task) => {
      const latestRun = runByTask.get(task.id) ?? null;
      const openQuestion = questionByTask.get(task.id) ?? null;
      const runner = latestRun ? (runnerById.get(latestRun.runner_id) ?? null) : null;
      return composeTaskView({
        task,
        latestRun,
        openQuestion,
        queuedFollowUps: queuedByTask.get(task.id) ?? [],
        runner,
        now,
      });
    });
  }

  private async viewFor(task: AgentTask): Promise<AgentTaskView> {
    const now = this.now();
    const [runs, questions, queuedFollowUps] = await Promise.all([
      this.store.listLatestRuns(task.project_id, [task.id]),
      this.store.listOpenQuestions(task.project_id, [task.id]),
      this.store.listQueuedFollowUps(task.project_id, task.id),
    ]);
    const run = runs[0] ?? null;
    const question = questions[0] ?? null;
    const runner = run
      ? await this.store.getRunnerForProject(task.project_id, run.runner_id)
      : null;
    return composeTaskView({
      task,
      latestRun: run,
      openQuestion: question,
      queuedFollowUps,
      runner,
      now,
    });
  }

  private async requireTask(projectId: string, taskId: string): Promise<AgentTask> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return task;
  }

  private async latestRun(task: AgentTask): Promise<AgentTaskRun | null> {
    const runs = await this.store.listRuns(task.project_id, task.id);
    return runs[runs.length - 1] ?? null;
  }

  private async runnerForSelection(
    latest: AgentTaskRun,
    selection: TaskRunSelection,
  ): Promise<TaskRunner> {
    const target = await this.store.getRunnerForProject(latest.project_id, selection.runner_id);
    if (!target) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    if (target.id !== latest.runner_id) {
      const previous = await this.store.getRunnerForProject(latest.project_id, latest.runner_id);
      if (!previous || previous.device_id !== target.device_id) {
        throw new TaskError(
          409,
          'TASK_RUNNER_DEVICE_MISMATCH',
          'Choose an agent on the same computer to keep working in this task’s folders.',
        );
      }
    }
    const invalid = validateAgentTaskSelection(target, {
      model: selection.model,
      reasoningEffort: selection.reasoning_effort,
    });
    if (invalid) throw new TaskError(400, 'INVALID_MODEL_SELECTION', invalid);
    return target;
  }

  private async planContinuation(input: {
    task: AgentTask;
    pendingComment?: AgentTaskComment | null;
    pendingAnsweredQuestion?: AgentTaskQuestion;
    latest: AgentTaskRun;
    kind: AgentTaskRunContinuation['kind'];
    selection?: TaskRunSelection | undefined;
  }): Promise<EnqueueAgentTaskRunInput['run']> {
    const { task, latest, selection } = input;
    const runner = selection
      ? await this.runnerForSelection(latest, selection)
      : await this.store.getRunnerForProject(task.project_id, latest.runner_id);
    const runnerId = runner?.id ?? latest.runner_id;
    const agent = runner?.agent ?? latest.agent;
    const switching = runnerId !== latest.runner_id || agent !== latest.agent;
    const currentSession =
      !switching && runner?.capabilities.session_resume ? agentTaskRunAgentSessionId(latest) : null;
    const needsHistory = switching || currentSession === null;
    const [comments, questions, runs] = await Promise.all([
      this.store.listComments(task.project_id, task.id),
      this.store.listQuestions(task.project_id, task.id),
      needsHistory ? this.store.listRuns(task.project_id, task.id) : [latest],
    ]);
    const latestIndex = runs.findIndex((run) => run.id === latest.id);
    const throughLatest = latestIndex === -1 ? [latest] : runs.slice(0, latestIndex + 1);
    const priorSessionRun =
      switching && runner?.capabilities.session_resume
        ? throughLatest
            .slice()
            .reverse()
            .find(
              (run) =>
                run.runner_id === runnerId &&
                run.agent === agent &&
                run.status === 'completed' &&
                agentTaskRunAgentSessionId(run) !== null,
            )
        : undefined;
    const resumeFrom = currentSession ? latest : priorSessionRun;
    const resumeAgentSessionId =
      currentSession ?? agentTaskRunAgentSessionId(priorSessionRun ?? null);
    const subsequent = throughLatest.slice(
      throughLatest.findIndex((run) => run.id === resumeFrom?.id) + 1,
    );
    const prompt = buildAgentTaskRunPrompt({
      prompt: task.prompt,
      comments,
      questions,
      deliveredBefore: resumeFrom?.created_at ?? null,
      pendingComment: input.pendingComment ?? null,
      pendingAnsweredQuestion: input.pendingAnsweredQuestion ?? null,
      continuation: {
        kind: input.kind,
        progress: taskRunProgress(latest.result),
        ...(!resumeAgentSessionId ? { contextRestarted: true } : {}),
      },
      ...(needsHistory ? { handoffReplies: await this.handoffReplies(task, subsequent) } : {}),
    });
    return {
      runnerId,
      agent,
      model: selection ? selection.model : latest.model,
      reasoningEffort: selection ? selection.reasoning_effort : latest.reasoning_effort,
      prompt,
      resumeAgentSessionId,
    };
  }

  private async handoffReplies(task: AgentTask, runs: readonly AgentTaskRun[]) {
    const recentRuns = runs.slice(-64);
    const needsReply = new Set(
      recentRuns.filter((run) => !taskReplyText(run.result)).map((run) => run.id),
    );
    const replies = new Map<string, string>();
    if (needsReply.size > 0) {
      const messages = await this.store.listTaskMessages(task.project_id, task.id, {
        kinds: ['text', 'result'],
        limit: 256,
      });
      for (const message of messages) {
        const text = taskReplyText(message.payload);
        if (text && needsReply.has(message.run_id)) replies.set(message.run_id, text);
      }
    }
    return recentRuns.flatMap((run) => {
      const text = taskReplyText(run.result) ?? replies.get(run.id);
      return text ? [{ at: run.completed_at ?? run.updated_at, agent: run.agent, text }] : [];
    });
  }

  private async requireRunnerRun(
    projectId: string,
    runnerId: string,
    runId: string,
  ): Promise<AgentTaskRun> {
    const run = await this.store.getRun(projectId, runId);
    if (!run) throw new TaskError(404, 'TASK_RUN_NOT_FOUND', 'Task run not found.');
    if (run.runner_id !== runnerId) {
      throw new TaskError(403, 'TASK_RUNNER_MISMATCH', 'Run belongs to another runner.');
    }
    return run;
  }

  private async requireActiveRunnerRun(
    projectId: string,
    runnerId: string,
    runId: string,
    attempt: number,
  ): Promise<AgentTaskRun> {
    const run = await this.requireRunnerRun(projectId, runnerId, runId);
    if (run.attempts !== attempt) {
      throw new TaskError(409, 'TASK_ATTEMPT_STALE', 'This run attempt is no longer active.');
    }
    if (run.status !== 'dispatched' && run.status !== 'running') {
      throw new TaskError(409, 'TASK_NOT_ACTIVE', 'Run is not accepting messages.');
    }
    return run;
  }
}

function taskReplyText(payload: Record<string, unknown> | null): string | null {
  const text = payload?.['text'];
  return typeof text === 'string' ? text.trim() || null : null;
}

function taskRunnerPresence(runner: TaskRunner, now: number): TaskRunnerPresence {
  return {
    online: isTaskRunnerOnline(runner, now),
    last_seen_at: runner.last_seen_at,
    device_name: runner.device_name,
    session_resume: runner.capabilities.session_resume === true,
  };
}

function composeTaskView(input: {
  task: AgentTask;
  latestRun: AgentTaskRun | null;
  openQuestion: AgentTaskQuestion | null;
  queuedFollowUps: AgentTaskQueuedFollowUp[];
  runner: TaskRunner | null;
  now: number;
}): AgentTaskView {
  const subject = {
    stage: input.task.stage,
    updated_at: input.task.updated_at,
    latest_run: input.latestRun,
    open_question: input.openQuestion,
  };
  const attention: TaskAttention | null = deriveTaskAttention({
    task: subject,
    runner: input.runner ? taskRunnerPresence(input.runner, input.now) : null,
  });
  return {
    ...input.task,
    latest_run: input.latestRun,
    open_question: input.openQuestion,
    queued_follow_ups: input.queuedFollowUps,
    attention,
  };
}

function sleepFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}
