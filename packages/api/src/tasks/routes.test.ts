import { describe, expect, it } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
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
  isAgentTaskActiveRunStatus,
  isAgentTaskClosed,
  isAgentTaskTerminalRunStatus,
  isTaskRunnerOnline,
  reclaimExpiredAgentTaskRun,
  taskRunnerView,
  type AcceptAgentTaskInput,
  type AddAgentTaskCommentInput,
  type AgentTask,
  type AgentTaskComment,
  type AgentTaskMessage,
  type AgentTaskQuestion,
  type AgentTaskRun,
  type AgentTaskRunClaim,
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
import type { InboxStore, RecordInboxActivityInput } from '@provon/inbox/inbox-store';
import { createTaskRoutes } from './routes.js';
import { TaskService } from './task-service.js';

class MemoryAgentTaskStore implements AgentTaskStore {
  runners = new Map<string, TaskRunner>();
  tasks = new Map<string, AgentTask>();
  runs = new Map<string, AgentTaskRun>();
  messages = new Map<string, AgentTaskMessage[]>();
  comments = new Map<string, AgentTaskComment[]>();
  questions = new Map<string, AgentTaskQuestion[]>();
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
        runner.project_id === input.projectId &&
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
        last_seen_at: input.now,
        updated_at: input.now,
      };
      this.runners.set(updated.id, updated);
      return updated;
    }
    this.runnerCounter += 1;
    const runner: TaskRunner = {
      id: this.runnerCounter === 1 ? createTaskRunnerId() : `atrt_test_${this.runnerCounter}`,
      project_id: input.projectId,
      device_id: input.deviceId,
      device_name: input.deviceName,
      agent: input.agent,
      agent_version: input.agentVersion,
      status: 'online',
      capabilities: input.capabilities,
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
    projectId: string,
    runnerId: string,
    now: number,
  ): Promise<TaskRunnerHeartbeatResult | null> {
    const runner = await this.getRunner(projectId, runnerId);
    if (!runner) return null;
    const updated: TaskRunner = { ...runner, status: 'online', last_seen_at: now, updated_at: now };
    this.runners.set(updated.id, updated);
    const cancelRunIds = [...this.runs.values()]
      .filter(
        (run) =>
          run.project_id === projectId &&
          run.runner_id === runnerId &&
          run.cancel_requested_at !== null &&
          (run.status === 'dispatched' || run.status === 'running'),
      )
      .map((run) => run.id);
    return { runner: updated, cancelRunIds };
  }

  async markRunnerOffline(projectId: string, runnerId: string, now: number): Promise<void> {
    const runner = await this.getRunner(projectId, runnerId);
    if (!runner) return;
    this.runners.set(runnerId, { ...runner, status: 'offline', updated_at: now });
  }

  async getRunner(projectId: string, runnerId: string): Promise<TaskRunner | null> {
    const runner = this.runners.get(runnerId);
    return runner && runner.project_id === projectId ? runner : null;
  }

  async listRunners(projectId: string): Promise<TaskRunner[]> {
    return [...this.runners.values()].filter((runner) => runner.project_id === projectId);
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

  async listTasks(
    projectId: string,
    options: {
      stages?: readonly AgentTask['stage'][];
      createdByUserId?: string;
      limit?: number;
    } = {},
  ): Promise<AgentTask[]> {
    return [...this.tasks.values()]
      .filter(
        (task) =>
          task.project_id === projectId &&
          (!options.stages || options.stages.includes(task.stage)) &&
          (!options.createdByUserId ||
            (task.created_by_type === 'user' && task.created_by_id === options.createdByUserId)),
      )
      .sort((left, right) => right.updated_at - left.updated_at || right.id.localeCompare(left.id))
      .slice(0, options.limit ?? 50);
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
    const runner = await this.getRunner(input.projectId, input.runnerId);
    if (!runner) return null;
    for (const run of [...this.runs.values()]) {
      if (
        run.project_id === input.projectId &&
        run.runner_id === input.runnerId &&
        run.status === 'dispatched'
      ) {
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
          run.project_id === input.projectId &&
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
        run.project_id === input.projectId &&
        run.runner_id === input.runnerId &&
        (run.status === 'dispatched' || run.status === 'running'),
    );
    if (active.length >= runner.max_concurrent_tasks) return null;
    const candidate = [...this.runs.values()]
      .filter((run) => {
        if (run.project_id !== input.projectId || run.runner_id !== input.runnerId) return false;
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
        return { task, run: next };
      }
      const cancelled = applyAgentTaskRunCancelAck(active, now);
      this.runs.set(cancelled.id, cancelled);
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
    const runner = await this.getRunner(projectId, runnerId);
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
    return next;
  }
}

function resolverFor(capabilities: readonly string[]): AuthResolver {
  return {
    async resolve(): Promise<RequestContext> {
      return {
        organizationId: 'test-org',
        projectId: 'test-project',
        actor: {
          type: 'api_key',
          apiKeyId: 'key-test',
          apiKeyCapabilities: capabilities,
          apiKeyScope: { type: 'project', orgId: 'test-org', projectId: 'test-project' },
          accessState: 'active',
        },
      };
    },
  };
}

const runCapabilities = ['tasks:run', 'tasks:read', 'tasks:write'];
const PROJECT = 'test-project';
const BASE = `/v1/projects/${PROJECT}`;
const SOURCE_FOLDERS: TaskSourceFolder[] = [
  { path: '/workspace/project', primary: true },
  { path: '/workspace/dun-1', primary: false },
];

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

async function registerRunner(
  app: ReturnType<typeof createTaskRoutes>,
  extraCapabilities: Record<string, unknown> = {},
) {
  const response = await app.request(`${BASE}/runners/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      device_id: 'device-1',
      device_name: 'macbook',
      agent: 'claude',
      agent_version: '1.0.0',
      capabilities: {
        models: [{ id: 'sonnet', label: 'Sonnet', reasoning_efforts: ['low', 'high'] }],
        ...extraCapabilities,
      },
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { runner: { id: string } };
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
    `${BASE}/runners/${runnerId}/runs/claim`,
    json('POST', { max_runs: 1 }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { runs: AgentTaskRunClaim[]; wake_seq: number };
}

describe('agent task routes', () => {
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
          `${BASE}/runners/${runner.id}/runs/claim`,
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
    expect(latest.prompt).toContain('Requested changes: Add a one-page summary.');
    expect(latest.prompt).toContain(
      'The previous agent session did not continue, so the full task history is included above.',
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
    await store.markRunnerOffline(PROJECT, runner.id, 10_000);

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

    await app.request(`${BASE}/runners/${runner.id}/heartbeat`, { method: 'POST' });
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

    const heartbeat = await app.request(`${BASE}/runners/${runner.id}/heartbeat`, {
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

    const register = await readOnlyApp.request(`${BASE}/runners/register`, {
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
    const response = await app.request(`${BASE}/runners/atrt_missing/runs/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ max_runs: 1 }),
    });
    expect(response.status).toBe(404);
  });

  it('exposes liveness through taskRunnerView', () => {
    const runner: TaskRunner = {
      id: 'atrt_1',
      project_id: PROJECT,
      device_id: 'device-1',
      device_name: 'mac',
      agent: 'claude',
      agent_version: null,
      status: 'online',
      capabilities: { models: [] },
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
