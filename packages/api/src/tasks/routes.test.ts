import { describe, expect, it } from 'vitest';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import type { MembershipRole } from '@provon/auth/access/roles';
import {
  AGENT_TASK_LEASE_MS,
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
import { createTaskRoutes } from './routes.js';

class MemoryAgentTaskStore implements AgentTaskStore {
  runners = new Map<string, TaskRunner>();
  tasks = new Map<string, AgentTask>();
  runs = new Map<string, AgentTaskRun>();
  messages = new Map<string, AgentTaskMessage[]>();
  comments = new Map<string, AgentTaskComment[]>();
  questions = new Map<string, AgentTaskQuestion[]>();
  watches = new Map<string, TaskWatch>();
  watchEvents: TaskWatchEventRecord[] = [];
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
    const run = this.newRun({
      projectId: input.projectId,
      taskId: task.id,
      runnerId: input.runnerId,
      agent: input.agent,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      prompt: input.prompt,
      resumeSessionId: null,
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
    const next = applyAgentTaskEnqueued(task, { waitNote: input.waitNote, now: input.now });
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
      resumeSessionId: input.run.resumeSessionId,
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
    if (!task || task.stage !== 'needs_you') return null;
    const question = (this.questions.get(input.taskId) ?? []).find(
      (entry) => entry.id === input.questionId && entry.status === 'open',
    );
    if (!question) return null;
    const answered: AgentTaskQuestion = {
      ...question,
      status: 'answered',
      answer: input.answer,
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
    const next = applyAgentTaskEnqueued(task, { waitNote: input.waitNote, now: input.now });
    this.tasks.set(next.id, next);
    const run = this.newRun({
      projectId: input.projectId,
      taskId: input.taskId,
      runnerId: input.run.runnerId,
      agent: input.run.agent,
      model: input.run.model,
      reasoningEffort: input.run.reasoningEffort,
      prompt: input.run.prompt,
      resumeSessionId: input.run.resumeSessionId,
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
            this.moveStage(reclaimed.task_id, 'needs_you', input.now);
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
    return { ...claimed, context_refs: task.context_refs, source_folders: task.source_folders };
  }

  async markRunRunning(
    projectId: string,
    runnerId: string,
    runId: string,
    now: number,
  ): Promise<AgentTaskRun | null> {
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId) return null;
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
    messages: readonly AppendAgentTaskMessageInput[],
  ): Promise<number> {
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId) return 0;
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
    result: Record<string, unknown>,
    now: number,
  ): Promise<AgentTaskRun | null> {
    return this.settle(projectId, runnerId, runId, {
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
    return this.settle(projectId, runnerId, runId, {
      run: (run) => applyAgentTaskRunFailure(run, now, failureReason, errorMessage, checkpoint),
      taskStage: 'needs_you',
      now,
    });
  }

  async askRunQuestion(
    input: AskAgentTaskQuestionInput,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTask } | null> {
    const run = await this.getRun(input.projectId, input.runId);
    if (!run || run.runner_id !== input.runnerId) return null;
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
    now: number,
  ): Promise<AgentTaskRun | null> {
    return this.settle(projectId, runnerId, runId, {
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
    const task = await this.getTask(projectId, taskId);
    if (!task) return null;
    if (isAgentTaskClosed(task.stage)) return { task, run: null };
    const runs = await this.listRuns(projectId, taskId);
    const active = runs.find((run) => isAgentTaskActiveRunStatus(run.status));
    if (active) {
      const next = applyAgentTaskRunCancelRequest(active, now);
      this.runs.set(next.id, next);
      return { task, run: next };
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

  async createTaskWatch(input: CreateTaskWatchInput): Promise<TaskWatch> {
    const existing = [...this.watches.values()].find(
      (watch) =>
        watch.project_id === input.projectId &&
        watch.task_id === input.taskId &&
        watch.provider === input.provider &&
        watch.kind === input.kind &&
        watch.repo === input.repo &&
        watch.number === input.number,
    );
    if (existing) return existing;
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
    this.watches.set(watch.id, watch);
    return watch;
  }

  async listTaskWatches(projectId: string, taskId: string): Promise<TaskWatch[]> {
    return [...this.watches.values()].filter(
      (watch) => watch.project_id === projectId && watch.task_id === taskId,
    );
  }

  async getTaskWatch(projectId: string, watchId: string): Promise<TaskWatch | null> {
    const watch = this.watches.get(watchId);
    return watch && watch.project_id === projectId ? watch : null;
  }

  async listWatchesForPullRequest(
    projectId: string,
    input: ListPullRequestWatchesInput,
  ): Promise<TaskWatch[]> {
    return [...this.watches.values()].filter(
      (watch) =>
        watch.project_id === projectId &&
        watch.provider === input.provider &&
        watch.kind === input.kind &&
        watch.repo === input.repo &&
        watch.number === input.number,
    );
  }

  async saveTaskWatch(watch: TaskWatch): Promise<TaskWatch> {
    this.watches.set(watch.id, watch);
    return watch;
  }

  async recordTaskWatchEvent(input: TaskWatchEventRecordInput): Promise<TaskWatchEventRecord> {
    const record: TaskWatchEventRecord = { id: createAgentTaskWatchEventId(), ...input };
    this.watchEvents.push(record);
    return record;
  }

  async listTaskWatchEvents(
    projectId: string,
    taskId: string,
    options: { limit?: number } = {},
  ): Promise<TaskWatchEventRecord[]> {
    return this.watchEvents
      .filter((event) => event.project_id === projectId && event.task_id === taskId)
      .sort(
        (left, right) => right.received_at - left.received_at || right.id.localeCompare(left.id),
      )
      .slice(0, options.limit ?? 50);
  }

  private newRun(input: {
    projectId: string;
    taskId: string;
    runnerId: string;
    agent: string;
    model: string | null;
    reasoningEffort: string | null;
    prompt: string;
    resumeSessionId: string | null;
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
      resume_session_id: input.resumeSessionId,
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
    this.tasks.set(taskId, { ...task, stage, wait_note: null, updated_at: now });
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
      run: (run: AgentTaskRun) => AgentTaskRun;
      taskStage: AgentTask['stage'];
      now: number;
    },
  ): Promise<AgentTaskRun | null> {
    const run = await this.getRun(projectId, runId);
    if (!run || run.runner_id !== runnerId) return null;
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

async function createApp(store: MemoryAgentTaskStore, capabilities = runCapabilities) {
  await store.setTaskSourceFolders(PROJECT, 'device-1', SOURCE_FOLDERS);
  return createTaskRoutes({
    authResolver: resolverFor(capabilities),
    store,
    now: () => 10_000,
    sleep: async () => undefined,
  });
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

async function registerRunner(app: ReturnType<typeof createTaskRoutes>) {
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
  it('lets an admin bind source folders for a runner computer and a teammate dispatch without choosing them', async () => {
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
    expect((await member.request(`${BASE}/tasks`, json('POST', task))).status).toBe(409);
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
      task: { created_by_id: 'user-member', source_folders: SOURCE_FOLDERS, stage: 'planned' },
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
      stage: 'planned',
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

    const started = await app.request(`${BASE}/runners/${runner.id}/runs/${runId}/start`, {
      method: 'POST',
    });
    expect(started.status).toBe(200);
    expect(((await started.json()) as { run: AgentTaskRun }).run.status).toBe('running');

    const messages = await app.request(`${BASE}/runners/${runner.id}/runs/${runId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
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
      body: JSON.stringify({ result: { session_id: 'sess-9' } }),
    });
    expect(completed.status).toBe(200);
    expect(((await completed.json()) as { run: AgentTaskRun }).run).toMatchObject({
      status: 'completed',
      result: { session_id: 'sess-9' },
    });

    const detail = await (await app.request(`${BASE}/tasks/${taskView.id}`)).json();
    expect(detail).toMatchObject({
      task: {
        stage: 'review',
        latest_run: { id: runId, status: 'completed', result: { session_id: 'sess-9' } },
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
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the failing test');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, { method: 'POST' });
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/complete`,
      json('POST', { result: { text: 'First attempt', session_id: 'sess-1' } }),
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
    expect(rejectedTask.stage).toBe('planned');
    expect(rejectedTask.latest_run).toMatchObject({
      status: 'queued',
      task_id: task.id,
      resume_session_id: 'sess-1',
    });
    expect(rejectedTask.latest_run.prompt).toContain('Also cover UTC+8.');
    expect(rejectedTask.latest_run.prompt).toContain('Requested changes: Add a regression test.');

    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    expect(secondRun.id).toBe(rejectedTask.latest_run.id);
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, {
      method: 'POST',
    });
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/complete`,
      json('POST', { result: { text: 'Second attempt' } }),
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

  it('parks a task on a runner question and resumes with the answer in the next run', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Reproduce the timezone failure');
    const firstRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, { method: 'POST' });

    const asked = await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/question`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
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
    expect(waiting.task.stage).toBe('needs_you');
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
    expect(resumed.stage).toBe('planned');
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
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, { method: 'POST' });
    const autoAsked = await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/question`,
      json('POST', {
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
    expect(afterAuto.task.stage).toBe('planned');
    expect(afterAuto.task.open_question).toBeNull();
    expect(afterAuto.task.latest_run.status).toBe('queued');
    expect(afterAuto.task.latest_run.prompt).toContain(
      'Question: Which timezone should I reproduce with?',
    );
    expect(afterAuto.task.latest_run.prompt).toContain('Team answer: UTC+8');

    autoAnswer = false;
    const secondRun = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${secondRun.id}/start`, {
      method: 'POST',
    });
    const manualAsked = await app.request(
      `${BASE}/runners/${runner.id}/runs/${secondRun.id}/question`,
      json('POST', {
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
    await app.request(`${BASE}/runners/${runner.id}/runs/${firstRun.id}/start`, { method: 'POST' });
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${firstRun.id}/fail`,
      json('POST', { failure_reason: 'agent_error', error: 'boom' }),
    );

    const failed = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTask & { latest_run: AgentTaskRun };
    };
    expect(failed.task.stage).toBe('needs_you');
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
    expect(resumed.stage).toBe('planned');
    expect(resumed.latest_run.status).toBe('queued');
    expect(resumed.latest_run.prompt).toContain(
      'Team comment: Run the suite with a single worker.',
    );
  });

  it('only alerts the task creator, with an observed commit that carries into the next run', async () => {
    const store = new MemoryAgentTaskStore();
    const runnerApp = await createApp(store);
    const memberApp = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const adminApp = createTaskRoutes({
      store,
      authResolver: userResolverFor('ADMIN'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(runnerApp);
    const { task } = await createTask(memberApp, runner.id, 'Open a PR for CSV export');
    const run = (await claimRun(runnerApp, runner.id)).runs[0]!;
    const runPath = `${BASE}/runners/${runner.id}/runs/${run.id}`;
    await runnerApp.request(`${runPath}/start`, { method: 'POST' });
    expect(await (await memberApp.request(`${BASE}/task-blockers`)).json()).toEqual({ tasks: [] });

    await store.markRunnerOffline(PROJECT, runner.id, 10_000);
    expect(await (await memberApp.request(`${BASE}/task-blockers`)).json()).toMatchObject({
      tasks: [{ taskId: task.id, blocker: { reason: 'runner_offline', localCommit: null } }],
    });
    await store.heartbeatRunner(PROJECT, runner.id, 10_000);

    const head = 'b'.repeat(40);
    const failed = await runnerApp.request(
      `${runPath}/fail`,
      json('POST', {
        failure_reason: 'git_push_authentication',
        error: 'Git rejected authentication during the last push.',
        result: { session_id: 'saved-session', base_commit: 'a'.repeat(40), head_commit: head },
      }),
    );
    expect(failed.status).toBe(200);
    expect(await (await memberApp.request(`${BASE}/task-blockers`)).json()).toMatchObject({
      tasks: [
        {
          taskId: task.id,
          blocker: {
            reason: 'git_authentication',
            localCommit: head,
            sessionRecorded: true,
          },
        },
      ],
    });
    expect(await (await adminApp.request(`${BASE}/task-blockers`)).json()).toEqual({ tasks: [] });
    expect((await runnerApp.request(`${BASE}/task-blockers`)).status).toBe(403);

    const continued = await memberApp.request(
      `${BASE}/tasks/${task.id}/continue`,
      json('POST', {}),
    );
    expect(continued.status).toBe(200);
    expect(await continued.json()).toMatchObject({
      task: {
        latest_run: { resume_session_id: 'saved-session', prompt: expect.stringContaining(head) },
      },
    });
    expect(await (await memberApp.request(`${BASE}/task-blockers`)).json()).toEqual({ tasks: [] });
  });

  it('waits on an offline runner and cancels queued and running work appropriately', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    await store.markRunnerOffline(PROJECT, runner.id, 10_000);

    const waiting = await createTask(app, runner.id, 'Offline task');
    expect(waiting.task).toMatchObject({
      stage: 'waiting',
      wait_note: 'Waiting for macbook to come online.',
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
      json('POST', { result: { text: 'done' } }),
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
    await app.request(`${BASE}/runners/${runner.id}/runs/${run.id}/start`, { method: 'POST' });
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

    const ack = await app.request(`${BASE}/runners/${runner.id}/runs/${run.id}/cancel-ack`, {
      method: 'POST',
    });
    expect(((await ack.json()) as { run: AgentTaskRun }).run.status).toBe('cancelled');
    expect(
      (
        (await (await app.request(`${BASE}/tasks/${running.task.id}`)).json()) as {
          task: AgentTask;
        }
      ).task.stage,
    ).toBe('canceled');
  });

  it('watches a pull request, wakes the task on a new commit, and audits silent events', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the failing test');
    const run = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${run.id}/start`, { method: 'POST' });
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${run.id}/complete`,
      json('POST', { result: { text: 'Done' } }),
    );

    const invalidRepo = await app.request(
      `${BASE}/tasks/${task.id}/watches`,
      json('POST', { repo: 'https://example.com/acme/docs', number: 12 }),
    );
    expect(invalidRepo.status).toBe(400);
    const watchCreated = await app.request(
      `${BASE}/tasks/${task.id}/watches`,
      json('POST', { repo: 'acme/docs', number: 12 }),
    );
    expect(watchCreated.status).toBe(201);
    const watch = ((await watchCreated.json()) as { watch: TaskWatch }).watch;
    expect(watch).toMatchObject({ status: 'watching', repo: 'acme/docs', number: 12 });
    expect(await (await app.request(`${BASE}/tasks/${task.id}/watches`)).json()).toMatchObject({
      watches: [{ id: watch.id }],
    });

    const ingest = (body: Record<string, unknown>) =>
      app.request(
        `${BASE}/task-events`,
        json('POST', {
          provider: 'github',
          kind: 'pull_request',
          repo: 'acme/docs',
          number: 12,
          draft: false,
          ...body,
        }),
      );

    const woke = await ingest({
      action: 'synchronize',
      head_sha: 'bbbb2222',
      actor: 'agent',
      actor_kind: 'agent',
      detail: 'CI red: pnpm test failed in test/date.test.ts',
      occurred_at: 9_000,
    });
    expect(woke.status).toBe(200);
    const wokeBody = (await woke.json()) as {
      results: Array<{ task_id: string; decision: string; reason: string; run_id: string | null }>;
    };
    expect(wokeBody.results).toEqual([
      expect.objectContaining({
        task_id: task.id,
        decision: 'wake',
        reason: 'woke',
        run_id: expect.any(String),
      }),
    ]);
    const runId = wokeBody.results[0]!.run_id;
    const afterWake = (await (await app.request(`${BASE}/tasks/${task.id}`)).json()) as {
      task: AgentTask & { latest_run: AgentTaskRun };
    };
    expect(afterWake.task.stage).toBe('planned');
    expect(afterWake.task.latest_run).toMatchObject({ id: runId, status: 'queued' });
    expect(afterWake.task.latest_run.prompt).toContain('Watched pull request acme/docs#12 update:');
    expect(afterWake.task.latest_run.prompt).toContain('- Event: synchronize by agent');
    expect(afterWake.task.latest_run.prompt).toContain(
      '- Detail: CI red: pnpm test failed in test/date.test.ts',
    );

    for (const [body, reason] of [
      [{ action: 'checks_passed', occurred_at: 9_100 }, 'no_action_needed'],
      [{ action: 'review_comment', draft: true, occurred_at: 9_200 }, 'draft_pr'],
      [{ action: 'synchronize', head_sha: 'bbbb2222', occurred_at: 9_300 }, 'duplicate_head'],
    ] as const) {
      const response = await ingest(body);
      const parsed = (await response.json()) as {
        results: Array<{ decision: string; reason: string }>;
      };
      expect(parsed.results[0]).toMatchObject({ decision: 'drop', reason });
    }

    const saved = await store.getTaskWatch(PROJECT, watch.id);
    expect(saved).toMatchObject({ head_sha: 'bbbb2222', fix_cycles: 1 });

    const events = (await (
      await app.request(`${BASE}/tasks/${task.id}/watch-events?limit=10`)
    ).json()) as { events: Array<{ decision: string; reason: string }> };
    expect(events.events.map((event) => event.reason)).toEqual([
      'duplicate_head',
      'draft_pr',
      'no_action_needed',
      'woke',
    ]);
  });

  it('pauses watches on human takeover and budgets, records the pause, and resumes cleanly', async () => {
    const store = new MemoryAgentTaskStore();
    const app = await createApp(store);
    const userApp = createTaskRoutes({
      store,
      authResolver: userResolverFor('MEMBER'),
      now: () => 10_000,
    });
    const { runner } = await registerRunner(app);
    const { task } = await createTask(app, runner.id, 'Fix the failing test');
    const run = (await claimRun(app, runner.id)).runs[0]!;
    await app.request(`${BASE}/runners/${runner.id}/runs/${run.id}/start`, { method: 'POST' });
    await app.request(
      `${BASE}/runners/${runner.id}/runs/${run.id}/complete`,
      json('POST', { result: { text: 'Done' } }),
    );
    const created = await userApp.request(
      `${BASE}/tasks/${task.id}/watches`,
      json('POST', { repo: 'acme/docs', number: 12 }),
    );
    const watch = ((await created.json()) as { watch: TaskWatch }).watch;

    const ingest = (body: Record<string, unknown>) =>
      app.request(
        `${BASE}/task-events`,
        json('POST', { repo: 'acme/docs', number: 12, draft: false, ...body }),
      );

    const takeover = await ingest({
      action: 'synchronize',
      head_sha: 'cccc3333',
      actor: 'alice',
      actor_kind: 'team',
      occurred_at: 5_000,
    });
    expect(
      ((await takeover.json()) as { results: Array<{ decision: string; reason: string }> })
        .results[0],
    ).toMatchObject({ decision: 'pause', reason: 'human_takeover' });
    expect(await store.getTaskWatch(PROJECT, watch.id)).toMatchObject({
      status: 'paused',
      paused_reason: 'human_takeover',
    });
    const thread = (await (await userApp.request(`${BASE}/tasks/${task.id}/thread`)).json()) as {
      comments: AgentTaskComment[];
    };
    expect(thread.comments.at(-1)).toMatchObject({
      author_type: 'system',
      body: expect.stringContaining('Resume when you want it to continue.'),
    });

    const ignored = await ingest({
      action: 'checks_failed',
      head_sha: 'dddd4444',
      occurred_at: 5_100,
    });
    expect(
      ((await ignored.json()) as { results: Array<{ reason: string }> }).results[0]!.reason,
    ).toBe('already_paused');

    const resumed = await userApp.request(`${BASE}/tasks/${task.id}/watches/${watch.id}/resume`, {
      method: 'POST',
    });
    expect(((await resumed.json()) as { watch: TaskWatch }).watch).toMatchObject({
      status: 'watching',
      paused_reason: null,
      fix_cycles: 0,
      comment_wakes: 0,
    });

    await store.saveTaskWatch({
      ...(await store.getTaskWatch(PROJECT, watch.id))!,
      fix_cycles: 3,
    });
    const fixCapped = await ingest({
      action: 'checks_failed',
      head_sha: 'dddd4444',
      occurred_at: 5_200,
    });
    expect(
      ((await fixCapped.json()) as { results: Array<{ decision: string; reason: string }> })
        .results[0],
    ).toMatchObject({ decision: 'pause', reason: 'fix_cycle_cap' });

    await store.saveTaskWatch({
      ...(await store.getTaskWatch(PROJECT, watch.id))!,
      status: 'watching',
      paused_reason: null,
      fix_cycles: 0,
      comment_wakes: 10,
    });
    const commentCapped = await ingest({
      action: 'review_comment',
      head_sha: 'dddd4444',
      occurred_at: 5_300,
    });
    expect(
      ((await commentCapped.json()) as { results: Array<{ decision: string; reason: string }> })
        .results[0],
    ).toMatchObject({ decision: 'pause', reason: 'comment_cap' });

    await store.saveTaskWatch({
      ...(await store.getTaskWatch(PROJECT, watch.id))!,
      status: 'watching',
      paused_reason: null,
      comment_wakes: 0,
    });
    const merged = await ingest({
      action: 'merged',
      head_sha: 'dddd4444',
      draft: null,
      occurred_at: 5_400,
    });
    expect(
      ((await merged.json()) as { results: Array<{ decision: string }> }).results[0],
    ).toMatchObject({ decision: 'wake' });
    expect((await store.getTaskWatch(PROJECT, watch.id))?.status).toBe('merged');
    const terminal = await userApp.request(`${BASE}/tasks/${task.id}/watches/${watch.id}/resume`, {
      method: 'POST',
    });
    expect(terminal.status).toBe(409);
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
