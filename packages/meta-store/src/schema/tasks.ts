import {
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import type {
  TaskRunnerCapabilities,
  TaskRunnerStatus,
  AgentTaskContextRef,
  AgentTaskCommentKind,
  AgentTaskMessageKind,
  AgentTaskQuestionStatus,
  AgentTaskRunStatus,
  AgentTaskStage,
  TaskSourceFolder,
} from '@provon/tasks/tasks';
import type {
  TaskEventAction,
  TaskEventActorKind,
  TaskWatchEventDecision,
  TaskWatchEventReason,
  TaskWatchKind,
  TaskWatchPauseReason,
  TaskWatchProvider,
  TaskWatchStatus,
} from '@provon/tasks/task-watch';
import { projects } from './tenancy.js';

export const projectTaskSourceFolders = sqliteTable(
  'project_task_source_folders',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    deviceId: text('device_id').notNull(),
    folders: text('folders', { mode: 'json' }).$type<TaskSourceFolder[]>().notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.deviceId] }),
  }),
);

export const taskRunners = sqliteTable(
  'task_runners',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name').notNull(),
    agent: text('agent').notNull(),
    agentVersion: text('agent_version'),
    status: text('status').$type<TaskRunnerStatus>().notNull().default('online'),
    capabilities: text('capabilities', { mode: 'json' })
      .$type<TaskRunnerCapabilities>()
      .notNull()
      .default({ models: [] }),
    maxConcurrentTasks: integer('max_concurrent_tasks').notNull().default(1),
    wakeSeq: integer('wake_seq').notNull().default(0),
    lastSeenAt: integer('last_seen_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    deviceAgentUnique: uniqueIndex('idx_task_runners_project_device_agent').on(
      table.projectId,
      table.deviceId,
      table.agent,
    ),
    statusIdx: index('idx_task_runners_project_status').on(table.projectId, table.status),
  }),
);

export const agentTasks = sqliteTable(
  'agent_tasks',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    prompt: text('prompt').notNull(),
    contextRefs: text('context_refs', { mode: 'json' })
      .$type<AgentTaskContextRef[]>()
      .notNull()
      .default([]),
    sourceFolders: text('source_folders', { mode: 'json' }).$type<TaskSourceFolder[]>().notNull(),
    stage: text('stage').$type<AgentTaskStage>().notNull(),
    waitNote: text('wait_note'),
    createdByType: text('created_by_type').notNull(),
    createdById: text('created_by_id').notNull(),
    acceptedAt: integer('accepted_at'),
    acceptedByType: text('accepted_by_type'),
    acceptedById: text('accepted_by_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    stageIdx: index('idx_agent_tasks_project_stage_updated').on(
      table.projectId,
      table.stage,
      table.updatedAt,
    ),
    projectUpdatedIdx: index('idx_agent_tasks_project_updated').on(
      table.projectId,
      table.updatedAt,
    ),
  }),
);

export const agentTaskRuns = sqliteTable(
  'agent_task_runs',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    runnerId: text('runner_id').notNull(),
    agent: text('agent').notNull(),
    model: text('model'),
    reasoningEffort: text('reasoning_effort'),
    prompt: text('prompt').notNull(),
    resumeSessionId: text('resume_session_id'),
    status: text('status').$type<AgentTaskRunStatus>().notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    leaseExpiresAt: integer('lease_expires_at'),
    cancelRequestedAt: integer('cancel_requested_at'),
    dispatchedAt: integer('dispatched_at'),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    failureReason: text('failure_reason'),
    result: text('result', { mode: 'json' }).$type<Record<string, unknown>>(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    runnerFk: foreignKey({
      columns: [table.projectId, table.runnerId],
      foreignColumns: [taskRunners.projectId, taskRunners.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    queueIdx: index('idx_agent_task_runs_runner_status_created').on(
      table.projectId,
      table.runnerId,
      table.status,
      table.createdAt,
    ),
    taskIdx: index('idx_agent_task_runs_task_created').on(
      table.projectId,
      table.taskId,
      table.createdAt,
    ),
  }),
);

export const agentTaskMessages = sqliteTable(
  'agent_task_messages',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    runId: text('run_id').notNull(),
    seq: integer('seq').notNull(),
    kind: text('kind').$type<AgentTaskMessageKind>().notNull(),
    payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    runSeqUnique: uniqueIndex('idx_agent_task_messages_run_seq').on(
      table.projectId,
      table.runId,
      table.seq,
    ),
    runFk: foreignKey({
      columns: [table.projectId, table.runId],
      foreignColumns: [agentTaskRuns.projectId, agentTaskRuns.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
  }),
);

export const agentTaskComments = sqliteTable(
  'agent_task_comments',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    kind: text('kind').$type<AgentTaskCommentKind>().notNull(),
    authorType: text('author_type').notNull(),
    authorId: text('author_id').notNull(),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    taskCreatedIdx: index('idx_agent_task_comments_task_created').on(
      table.projectId,
      table.taskId,
      table.createdAt,
    ),
  }),
);

export const agentTaskQuestions = sqliteTable(
  'agent_task_questions',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    runId: text('run_id'),
    text: text('text').notNull(),
    status: text('status').$type<AgentTaskQuestionStatus>().notNull(),
    askedByType: text('asked_by_type').notNull(),
    askedById: text('asked_by_id').notNull(),
    askedAt: integer('asked_at').notNull(),
    answer: text('answer'),
    answeredByType: text('answered_by_type'),
    answeredById: text('answered_by_id'),
    answeredAt: integer('answered_at'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    taskAskedIdx: index('idx_agent_task_questions_task_asked').on(
      table.projectId,
      table.taskId,
      table.askedAt,
    ),
  }),
);

export const agentTaskWatches = sqliteTable(
  'agent_task_watches',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    provider: text('provider').$type<TaskWatchProvider>().notNull(),
    kind: text('kind').$type<TaskWatchKind>().notNull(),
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    status: text('status').$type<TaskWatchStatus>().notNull(),
    draft: integer('draft', { mode: 'boolean' }),
    headSha: text('head_sha'),
    lastEventAt: integer('last_event_at'),
    fixCycles: integer('fix_cycles').notNull().default(0),
    commentWakes: integer('comment_wakes').notNull().default(0),
    pausedReason: text('paused_reason').$type<TaskWatchPauseReason>(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    taskPullRequestUnique: uniqueIndex('idx_agent_task_watches_task_pull_request').on(
      table.projectId,
      table.taskId,
      table.provider,
      table.kind,
      table.repo,
      table.number,
    ),
    pullRequestIdx: index('idx_agent_task_watches_pull_request').on(
      table.projectId,
      table.provider,
      table.kind,
      table.repo,
      table.number,
    ),
  }),
);

export const agentTaskWatchEvents = sqliteTable(
  'agent_task_watch_events',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    watchId: text('watch_id').notNull(),
    provider: text('provider').$type<TaskWatchProvider>().notNull(),
    kind: text('kind').$type<TaskWatchKind>().notNull(),
    repo: text('repo').notNull(),
    number: integer('number').notNull(),
    action: text('action').$type<TaskEventAction>().notNull(),
    headSha: text('head_sha'),
    draft: integer('draft', { mode: 'boolean' }),
    actor: text('actor'),
    actorKind: text('actor_kind').$type<TaskEventActorKind>().notNull(),
    detail: text('detail'),
    occurredAt: integer('occurred_at').notNull(),
    receivedAt: integer('received_at').notNull(),
    decision: text('decision').$type<TaskWatchEventDecision>().notNull(),
    reason: text('reason').$type<TaskWatchEventReason>().notNull(),
    runId: text('run_id'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    taskFk: foreignKey({
      columns: [table.projectId, table.taskId],
      foreignColumns: [agentTasks.projectId, agentTasks.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    watchFk: foreignKey({
      columns: [table.projectId, table.watchId],
      foreignColumns: [agentTaskWatches.projectId, agentTaskWatches.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    taskReceivedIdx: index('idx_agent_task_watch_events_task_received').on(
      table.projectId,
      table.taskId,
      table.receivedAt,
    ),
  }),
);
