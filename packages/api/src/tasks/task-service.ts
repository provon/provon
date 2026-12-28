import {
  AGENT_TASK_CLAIM_WAIT_MAX_MS,
  AGENT_TASK_LEASE_MS,
  AGENT_TASK_STATUS_GROUP_STAGES,
  TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
  agentTaskRunSessionId,
  buildAgentTaskRunPrompt,
  isTaskRunnerOnline,
  taskRunnerView,
  validateAgentTaskSelection,
  type AgentTask,
  type AgentTaskComment,
  type AgentTaskContextRef,
  type AgentTaskMessage,
  type AgentTaskMessageKind,
  type AgentTaskQuestion,
  type AgentTaskRun,
  type AgentTaskRunClaim,
  type AgentTaskStatusGroup,
  type AgentTaskStore,
  type AgentTaskView,
  type TaskRunner,
  type TaskRunnerCapabilities,
  type TaskRunnerView,
  type TaskSourceFolder,
  type TaskSourceFolders,
} from '@provon/tasks/tasks';
import {
  buildTaskWatchEventPrompt,
  decideTaskWatchEvent,
  type TaskEventAction,
  type TaskEventActorKind,
  type TaskWatch,
  type TaskWatchEventDecision,
  type TaskWatchEventInput,
  type TaskWatchEventReason,
  type TaskWatchKind,
  type TaskWatchProvider,
} from '@provon/tasks/task-watch';
import type { TaskQuestionResponder } from './question-responder.js';
import { checkTaskBlocker, type TaskBlockerNotice } from '@provon/checks/task-blocker';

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
  projectId: string;
  deviceId: string;
  deviceName: string;
  agent: string;
  agentVersion: string | null;
  capabilities: TaskRunnerCapabilities;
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
}

export interface ClaimAgentTaskRunsCommand {
  projectId: string;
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
  messages: readonly {
    seq: number;
    kind: AgentTaskMessageKind;
    payload: Record<string, unknown>;
  }[];
}

export interface TaskServiceOptions {
  store: AgentTaskStore;
  /** Question-answering bridge; absent keeps every question waiting for a person. */
  questionResponder?: TaskQuestionResponder;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface CreateTaskWatchCommand {
  projectId: string;
  taskId: string;
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
}

export interface IngestTaskWatchEventCommand {
  projectId: string;
  provider: TaskWatchProvider;
  kind: TaskWatchKind;
  repo: string;
  number: number;
  action: TaskEventAction;
  headSha: string | null;
  draft: boolean | null;
  actor: string | null;
  actorKind: TaskEventActorKind;
  reviewBot: boolean;
  detail: string | null;
  occurredAt: number | null;
}

export interface TaskWatchEventOutcome {
  watch_id: string;
  task_id: string;
  decision: TaskWatchEventDecision;
  reason: TaskWatchEventReason;
  run_id: string | null;
  handoff_note: string | null;
}

/**
 * Application service for task runners, work items, runs, team comments and
 * questions. Keeps the claim loop, ownership checks, stage transitions and
 * follow-up prompt assembly out of the route module; the store owns atomic row
 * transitions.
 */
export class TaskService {
  private readonly store: AgentTaskStore;
  private readonly questionResponder?: TaskQuestionResponder;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(options: TaskServiceOptions) {
    this.store = options.store;
    this.questionResponder = options.questionResponder;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleepFor;
  }

  async registerRunner(command: RegisterTaskRunnerCommand): Promise<TaskRunnerView> {
    const now = this.now();
    const runner = await this.store.registerRunner({
      projectId: command.projectId,
      deviceId: command.deviceId,
      deviceName: command.deviceName,
      agent: command.agent,
      agentVersion: command.agentVersion,
      capabilities: command.capabilities,
      now,
    });
    return taskRunnerView(runner, now);
  }

  async heartbeatRunner(
    projectId: string,
    runnerId: string,
  ): Promise<{ runner: TaskRunnerView; cancelRunIds: string[]; nextHeartbeatMs: number }> {
    const now = this.now();
    const result = await this.store.heartbeatRunner(projectId, runnerId, now);
    if (!result) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    return {
      runner: taskRunnerView(result.runner, now),
      cancelRunIds: result.cancelRunIds,
      nextHeartbeatMs: TASK_RUNNER_HEARTBEAT_INTERVAL_MS,
    };
  }

  async deregisterRunner(projectId: string, runnerId: string): Promise<void> {
    const runner = await this.store.getRunner(projectId, runnerId);
    if (!runner) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    await this.store.markRunnerOffline(projectId, runnerId, this.now());
  }

  async listRunners(projectId: string): Promise<TaskRunnerView[]> {
    const now = this.now();
    const runners = await this.store.listRunners(projectId);
    return runners.map((runner) => taskRunnerView(runner, now));
  }

  listTaskSourceFolders(projectId: string): Promise<TaskSourceFolders[]> {
    return this.store.listTaskSourceFolders(projectId);
  }

  async setTaskSourceFolders(
    projectId: string,
    deviceId: string,
    folders: TaskSourceFolder[],
  ): Promise<TaskSourceFolders> {
    const runners = await this.store.listRunners(projectId);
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
    const runner = await this.store.getRunner(command.projectId, command.runnerId);
    if (!runner) throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
    const selectionError = validateAgentTaskSelection(runner, {
      model: command.model,
      reasoningEffort: command.reasoningEffort,
    });
    if (selectionError) throw new TaskError(400, 'INVALID_MODEL_SELECTION', selectionError);
    const bindings = await this.store.listTaskSourceFolders(command.projectId);
    const binding = bindings.find((candidate) => candidate.device_id === runner.device_id);
    if (!binding || binding.folders.length === 0) {
      throw new TaskError(
        409,
        'TASK_SOURCE_FOLDERS_REQUIRED',
        `Add source folders on ${runner.device_name} before running tasks.`,
      );
    }
    const now = this.now();
    const waitNote = runnerWaitNote(runner, now);
    const { task, run } = await this.store.createTask({
      projectId: command.projectId,
      runnerId: command.runnerId,
      agent: runner.agent,
      createdByType: command.actorType,
      createdById: command.actorId,
      prompt: command.prompt,
      model: command.model,
      reasoningEffort: command.reasoningEffort,
      contextRefs: command.contextRefs,
      sourceFolders: binding.folders,
      stage: waitNote === null ? 'planned' : 'waiting',
      waitNote,
      now,
    });
    return { ...task, latest_run: run, open_question: null };
  }

  async listTasks(
    projectId: string,
    options: { status: AgentTaskStatusGroup | null; limit: number },
  ): Promise<AgentTaskView[]> {
    const tasks = await this.store.listTasks(projectId, {
      ...(options.status ? { stages: AGENT_TASK_STATUS_GROUP_STAGES[options.status] } : {}),
      limit: options.limit,
    });
    return this.viewsFor(tasks);
  }

  async listTaskBlockers(projectId: string, userId: string): Promise<TaskBlockerNotice[]> {
    const tasks = await this.store.listTasks(projectId, {
      stages: ['working', 'needs_you'],
      createdByUserId: userId,
      limit: 100,
    });
    if (tasks.length === 0) return [];
    const [views, runners] = await Promise.all([
      this.viewsFor(tasks),
      tasks.some((task) => task.stage === 'working') ? this.listRunners(projectId) : [],
    ]);
    const runnerById = new Map(runners.map((runner) => [runner.id, runner]));
    return views.flatMap((task) => {
      const runner = task.latest_run ? runnerById.get(task.latest_run.runner_id) : undefined;
      const blocker = checkTaskBlocker(task, runner);
      return blocker
        ? [
            {
              taskId: task.id,
              taskTitle: task.prompt.replace(/\s+/g, ' ').trim().slice(0, 100),
              blocker,
            },
          ]
        : [];
    });
  }

  async getTask(projectId: string, taskId: string): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return this.viewFor(task);
  }

  async listRuns(projectId: string, taskId: string): Promise<AgentTaskRun[]> {
    await this.getTask(projectId, taskId);
    return this.store.listRuns(projectId, taskId);
  }

  async listThread(
    projectId: string,
    taskId: string,
  ): Promise<{ comments: AgentTaskComment[]; questions: AgentTaskQuestion[] }> {
    await this.getTask(projectId, taskId);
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
    options: { runId: string | null; afterSeq: number; limit: number },
  ): Promise<AgentTaskMessage[]> {
    await this.getTask(projectId, taskId);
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
  ): Promise<{ comment: AgentTaskComment; task: AgentTaskView }> {
    await this.getTask(projectId, taskId);
    const comment = await this.store.addComment({
      projectId,
      taskId,
      kind: 'comment',
      authorType: actor.type,
      authorId: actor.id,
      body,
      now: this.now(),
    });
    if (!comment) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return { comment, task: await this.getTask(projectId, taskId) };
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
    return this.viewFor(result.task);
  }

  async requestChanges(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    feedback: string,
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
    const now = this.now();
    const pendingComment: AgentTaskComment = {
      id: 'pending',
      task_id: taskId,
      kind: 'rejection',
      author_type: actor.type,
      author_id: actor.id,
      body: feedback,
      created_at: now,
    };
    const prompt = await this.promptForRun({ task, pendingComment });
    const waitNote = await this.waitNoteFor(latest, now);
    const result = await this.store.enqueueRun({
      projectId,
      taskId,
      expectedStage: 'review',
      nextStage: waitNote === null ? 'planned' : 'waiting',
      waitNote,
      comment: {
        kind: 'rejection',
        authorType: actor.type,
        authorId: actor.id,
        body: feedback,
      },
      run: {
        runnerId: latest.runner_id,
        agent: latest.agent,
        model: latest.model,
        reasoningEffort: latest.reasoning_effort,
        prompt,
        resumeSessionId: agentTaskRunSessionId(latest),
      },
      now,
    });
    if (!result) {
      throw new TaskError(
        409,
        'TASK_NOT_IN_REVIEW',
        'Only a task in review can receive requested changes.',
      );
    }
    return { ...result.task, latest_run: result.run, open_question: null };
  }

  async answerQuestion(
    projectId: string,
    taskId: string,
    questionId: string,
    actor: TaskActor,
    answer: string,
    options: { notifyQuestionResponder?: boolean } = {},
  ): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    const questions = await this.store.listQuestions(projectId, taskId);
    const question = questions.find((candidate) => candidate.id === questionId);
    if (!question) throw new TaskError(404, 'TASK_QUESTION_NOT_FOUND', 'Task question not found.');
    if (question.status !== 'open' || task.stage !== 'needs_you') {
      throw new TaskError(
        409,
        'TASK_QUESTION_NOT_OPEN',
        'This question is no longer waiting for an answer.',
      );
    }
    const latest = await this.latestRun(task);
    if (!latest) throw new TaskError(409, 'TASK_HAS_NO_RUNS', 'Task has no runs to follow up.');
    const now = this.now();
    const answeredQuestion: AgentTaskQuestion = {
      ...question,
      status: 'answered',
      answer,
      answered_by_type: actor.type,
      answered_by_id: actor.id,
      answered_at: now,
    };
    const prompt = await this.promptForRun({
      task,
      pendingAnsweredQuestion: answeredQuestion,
      resumeFrom: latest,
    });
    const waitNote = await this.waitNoteFor(latest, now);
    const result = await this.store.answerQuestion({
      projectId,
      taskId,
      questionId,
      answer,
      answeredByType: actor.type,
      answeredById: actor.id,
      nextStage: waitNote === null ? 'planned' : 'waiting',
      waitNote,
      run: {
        runnerId: latest.runner_id,
        agent: latest.agent,
        model: latest.model,
        reasoningEffort: latest.reasoning_effort,
        prompt,
        resumeSessionId: agentTaskRunSessionId(latest),
      },
      now,
    });
    if (!result) {
      throw new TaskError(
        409,
        'TASK_QUESTION_NOT_OPEN',
        'This question is no longer waiting for an answer.',
      );
    }
    if (options.notifyQuestionResponder !== false && this.questionResponder) {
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
    return { ...result.task, latest_run: result.run, open_question: null };
  }

  async continueTask(
    projectId: string,
    taskId: string,
    actor: TaskActor,
    note: string | null,
  ): Promise<AgentTaskView> {
    const task = await this.store.getTask(projectId, taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    if (task.stage !== 'needs_you') {
      throw new TaskError(
        409,
        'TASK_NOT_CONTINUABLE',
        'Only a task waiting on the team can continue with a new run.',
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
    const now = this.now();
    const pendingComment: AgentTaskComment | null = note
      ? {
          id: 'pending',
          task_id: taskId,
          kind: 'comment',
          author_type: actor.type,
          author_id: actor.id,
          body: note,
          created_at: now,
        }
      : null;
    const prompt = await this.promptForRun({ task, pendingComment, resumeFrom: latest });
    const waitNote = await this.waitNoteFor(latest, now);
    const result = await this.store.enqueueRun({
      projectId,
      taskId,
      expectedStage: task.stage,
      nextStage: waitNote === null ? 'planned' : 'waiting',
      waitNote,
      comment: pendingComment
        ? {
            kind: 'comment',
            authorType: actor.type,
            authorId: actor.id,
            body: pendingComment.body,
          }
        : null,
      run: {
        runnerId: latest.runner_id,
        agent: latest.agent,
        model: latest.model,
        reasoningEffort: latest.reasoning_effort,
        prompt,
        resumeSessionId: agentTaskRunSessionId(latest),
      },
      now,
    });
    if (!result) {
      throw new TaskError(
        409,
        'TASK_NOT_CONTINUABLE',
        'Only a task waiting on the team can continue with a new run.',
      );
    }
    return { ...result.task, latest_run: result.run, open_question: null };
  }

  async cancelTask(projectId: string, taskId: string): Promise<AgentTaskView> {
    const result = await this.store.requestTaskCancel(projectId, taskId, this.now());
    if (!result) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return this.viewFor(result.task);
  }

  async createTaskWatch(command: CreateTaskWatchCommand): Promise<TaskWatch> {
    const task = await this.store.getTask(command.projectId, command.taskId);
    if (!task) throw new TaskError(404, 'TASK_NOT_FOUND', 'Agent task not found.');
    return this.store.createTaskWatch({
      projectId: command.projectId,
      taskId: command.taskId,
      provider: command.provider,
      kind: command.kind,
      repo: command.repo,
      number: command.number,
      now: this.now(),
    });
  }

  async listTaskWatches(projectId: string, taskId: string): Promise<TaskWatch[]> {
    await this.getTask(projectId, taskId);
    return this.store.listTaskWatches(projectId, taskId);
  }

  async listTaskWatchEvents(
    projectId: string,
    taskId: string,
    options: { limit: number },
  ): Promise<Awaited<ReturnType<AgentTaskStore['listTaskWatchEvents']>>> {
    await this.getTask(projectId, taskId);
    return this.store.listTaskWatchEvents(projectId, taskId, options);
  }

  async stopTaskWatch(projectId: string, taskId: string, watchId: string): Promise<TaskWatch> {
    const watch = await this.requireWatch(projectId, taskId, watchId);
    if (watch.status === 'stopped') return watch;
    return this.store.saveTaskWatch({
      ...watch,
      status: 'stopped',
      updated_at: this.now(),
    });
  }

  async resumeTaskWatch(projectId: string, taskId: string, watchId: string): Promise<TaskWatch> {
    const watch = await this.requireWatch(projectId, taskId, watchId);
    if (watch.status === 'merged' || watch.status === 'closed') {
      throw new TaskError(409, 'TASK_WATCH_TERMINAL', 'This pull request watch is finished.');
    }
    if (watch.status === 'watching') return watch;
    return this.store.saveTaskWatch({
      ...watch,
      status: 'watching',
      paused_reason: null,
      fix_cycles: 0,
      comment_wakes: 0,
      updated_at: this.now(),
    });
  }

  /**
   * Apply one pull-request event to every watch on that pull request. Each
   * watch's pure rule decides wake, silent drop, or pause; the decision and the
   * resulting run id are always recorded for audit.
   */
  async ingestTaskWatchEvent(
    command: IngestTaskWatchEventCommand,
  ): Promise<TaskWatchEventOutcome[]> {
    const now = this.now();
    const event: TaskWatchEventInput = {
      provider: command.provider,
      kind: command.kind,
      repo: command.repo,
      number: command.number,
      action: command.action,
      head_sha: command.headSha,
      draft: command.draft,
      actor: command.actor,
      actor_kind: command.actorKind,
      review_bot: command.reviewBot,
      detail: command.detail,
      occurred_at: command.occurredAt ?? now,
    };
    const watches = await this.store.listWatchesForPullRequest(command.projectId, {
      provider: event.provider,
      kind: event.kind,
      repo: event.repo,
      number: event.number,
    });
    const outcomes: TaskWatchEventOutcome[] = [];
    for (const watch of watches) {
      const task = await this.store.getTask(command.projectId, watch.task_id);
      if (!task) continue;
      const decision = decideTaskWatchEvent({
        watch,
        event,
        taskStage: task.stage,
        now,
      });
      let finalDecision: TaskWatchEventDecision = decision.decision;
      let finalReason: TaskWatchEventReason = decision.reason;
      let savedWatch = decision.watch;
      let runId: string | null = null;
      let handoffNote = decision.handoff_note;
      if (decision.decision === 'wake') {
        const latest = await this.latestRun(task);
        if (!latest) {
          finalDecision = 'drop';
          finalReason = 'task_busy';
          savedWatch = watch;
          handoffNote = null;
        } else {
          const [comments, questions] = await Promise.all([
            this.store.listComments(command.projectId, task.id),
            this.store.listQuestions(command.projectId, task.id),
          ]);
          const prompt = buildTaskWatchEventPrompt({
            prompt: task.prompt,
            comments,
            questions,
            watch,
            event,
          });
          const waitNote = await this.waitNoteFor(latest, now);
          const enqueued = await this.store.enqueueRun({
            projectId: command.projectId,
            taskId: task.id,
            expectedStage: 'review',
            nextStage: waitNote === null ? 'planned' : 'waiting',
            waitNote,
            comment: null,
            run: {
              runnerId: latest.runner_id,
              agent: latest.agent,
              model: latest.model,
              reasoningEffort: latest.reasoning_effort,
              prompt,
              resumeSessionId: agentTaskRunSessionId(latest),
            },
            now,
          });
          if (enqueued) {
            runId = enqueued.run.id;
          } else {
            finalDecision = 'drop';
            finalReason = 'task_busy';
            savedWatch = watch;
            handoffNote = null;
          }
        }
      }
      await this.store.saveTaskWatch(savedWatch);
      if (finalDecision === 'pause' && handoffNote) {
        await this.store.addComment({
          projectId: command.projectId,
          taskId: task.id,
          kind: 'comment',
          authorType: 'system',
          authorId: 'watch',
          body: handoffNote,
          now,
        });
      }
      await this.store.recordTaskWatchEvent({
        project_id: command.projectId,
        task_id: watch.task_id,
        watch_id: watch.id,
        provider: event.provider,
        kind: event.kind,
        repo: event.repo,
        number: event.number,
        action: event.action,
        head_sha: event.head_sha,
        draft: event.draft,
        actor: event.actor,
        actor_kind: event.actor_kind,
        detail: event.detail,
        occurred_at: event.occurred_at,
        received_at: now,
        decision: finalDecision,
        reason: finalReason,
        run_id: runId,
      });
      outcomes.push({
        watch_id: watch.id,
        task_id: watch.task_id,
        decision: finalDecision,
        reason: finalReason,
        run_id: runId,
        handoff_note: handoffNote,
      });
    }
    return outcomes;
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
    let firstAttempt = true;
    while (true) {
      const runner = await this.store.getRunner(command.projectId, command.runnerId);
      if (!runner) {
        throw new TaskError(404, 'RUNNER_NOT_FOUND', 'Task runner not found.');
      }
      const shouldAttempt =
        firstAttempt || command.sinceWakeSeq === null || runner.wake_seq !== command.sinceWakeSeq;
      const runs: AgentTaskRunClaim[] = [];
      if (shouldAttempt && command.maxRuns > 0) {
        for (let index = 0; index < command.maxRuns; index += 1) {
          const run = await this.store.claimNextRun({
            projectId: command.projectId,
            runnerId: command.runnerId,
            now: this.now(),
            leaseMs: AGENT_TASK_LEASE_MS,
            ...(firstAttempt && command.heldRunIds !== null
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

  async startRun(projectId: string, runnerId: string, runId: string): Promise<AgentTaskRun> {
    const run = await this.store.markRunRunning(projectId, runnerId, runId, this.now());
    if (!run)
      throw new TaskError(409, 'TASK_NOT_DISPATCHED', 'Run is not claimable by this runner.');
    return run;
  }

  async reportMessages(command: ReportAgentTaskMessagesCommand): Promise<number> {
    const run = await this.requireRunnerRun(command.projectId, command.runnerId, command.runId);
    if (run.status !== 'dispatched' && run.status !== 'running') {
      throw new TaskError(409, 'TASK_NOT_ACTIVE', 'Run is not accepting messages.');
    }
    return this.store.appendMessages(
      command.projectId,
      command.runnerId,
      command.runId,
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
    result: Record<string, unknown>,
  ): Promise<AgentTaskRun> {
    const run = await this.store.completeRun(projectId, runnerId, runId, result, this.now());
    if (!run)
      throw new TaskError(409, 'TASK_NOT_ACTIVE', 'Run cannot be completed by this runner.');
    return run;
  }

  async failRun(
    projectId: string,
    runnerId: string,
    runId: string,
    failureReason: string,
    errorMessage: string,
    checkpoint: Record<string, unknown>,
  ): Promise<AgentTaskRun> {
    const run = await this.store.failRun(
      projectId,
      runnerId,
      runId,
      failureReason,
      errorMessage,
      this.now(),
      checkpoint,
    );
    if (!run) throw new TaskError(409, 'TASK_NOT_ACTIVE', 'Run cannot be failed by this runner.');
    return run;
  }

  async askRunQuestion(
    projectId: string,
    runnerId: string,
    runId: string,
    text: string,
    result: Record<string, unknown>,
  ): Promise<{ run: AgentTaskRun; question: AgentTaskQuestion; task: AgentTaskView }> {
    const answered = await this.store.askRunQuestion({
      projectId,
      runnerId,
      runId,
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
      task: { ...answered.task, latest_run: answered.run, open_question: answered.question },
    };
  }

  async cancelRunAck(projectId: string, runnerId: string, runId: string): Promise<AgentTaskRun> {
    const run = await this.store.cancelRunAck(projectId, runnerId, runId, this.now());
    if (!run)
      throw new TaskError(409, 'TASK_NOT_ACTIVE', 'Run cannot be cancelled by this runner.');
    return run;
  }

  private async viewsFor(tasks: readonly AgentTask[]): Promise<AgentTaskView[]> {
    if (tasks.length === 0) return [];
    const taskIds = tasks.map((task) => task.id);
    const [runs, questions] = await Promise.all([
      this.store.listLatestRuns(tasks[0]!.project_id, taskIds),
      this.store.listOpenQuestions(tasks[0]!.project_id, taskIds),
    ]);
    const runByTask = new Map(runs.map((run) => [run.task_id, run]));
    const questionByTask = new Map(questions.map((question) => [question.task_id, question]));
    return tasks.map((task) => ({
      ...task,
      latest_run: runByTask.get(task.id) ?? null,
      open_question: questionByTask.get(task.id) ?? null,
    }));
  }

  private async viewFor(task: AgentTask): Promise<AgentTaskView> {
    const [run] = await this.store.listLatestRuns(task.project_id, [task.id]);
    const [question] = await this.store.listOpenQuestions(task.project_id, [task.id]);
    return { ...task, latest_run: run ?? null, open_question: question ?? null };
  }

  private async latestRun(task: AgentTask): Promise<AgentTaskRun | null> {
    const runs = await this.store.listRuns(task.project_id, task.id);
    return runs[runs.length - 1] ?? null;
  }

  private async requireWatch(
    projectId: string,
    taskId: string,
    watchId: string,
  ): Promise<TaskWatch> {
    const watch = await this.store.getTaskWatch(projectId, watchId);
    if (!watch || watch.task_id !== taskId) {
      throw new TaskError(404, 'TASK_WATCH_NOT_FOUND', 'Task watch not found.');
    }
    return watch;
  }

  private async promptForRun(input: {
    task: AgentTask;
    pendingComment?: AgentTaskComment | null;
    pendingAnsweredQuestion?: AgentTaskQuestion;
    resumeFrom?: AgentTaskRun;
  }): Promise<string> {
    const [comments, questions] = await Promise.all([
      this.store.listComments(input.task.project_id, input.task.id),
      this.store.listQuestions(input.task.project_id, input.task.id),
    ]);
    const allComments = input.pendingComment ? [...comments, input.pendingComment] : comments;
    const allQuestions = input.pendingAnsweredQuestion
      ? questions.map((question) =>
          question.id === input.pendingAnsweredQuestion!.id
            ? input.pendingAnsweredQuestion!
            : question,
        )
      : questions;
    const prompt = buildAgentTaskRunPrompt({
      prompt: input.task.prompt,
      comments: allComments,
      questions: allQuestions,
    });
    if (!input.resumeFrom) return prompt;
    const blocker = checkTaskBlocker({
      ...input.task,
      open_question: input.pendingAnsweredQuestion ?? null,
      latest_run: input.resumeFrom,
    });
    if (!blocker) return prompt;
    const instructions = [
      'This continues an interrupted task. Inspect the existing workspace and preserve completed work.',
      ...(blocker.localCommit
        ? [`The runner last observed local commit ${blocker.localCommit}.`]
        : []),
      'Verify the result of any previous external write before repeating it.',
    ];
    return `${prompt}\n\nResume instructions:\n${instructions.join(' ')}`;
  }

  private async waitNoteFor(latest: AgentTaskRun, now: number): Promise<string | null> {
    const runner = await this.store.getRunner(latest.project_id, latest.runner_id);
    return runnerWaitNote(runner, now);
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
}

/** Waiting note while the bound runner is offline; null when it can claim now. */
function runnerWaitNote(runner: TaskRunner | null, now: number): string | null {
  if (runner && isTaskRunnerOnline(runner, now)) return null;
  return runner
    ? `Waiting for ${runner.device_name} to come online.`
    : 'Waiting for the task runner to come online.';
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
