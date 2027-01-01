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
  TaskRunnerCheckResult,
  TaskRunnerCheckStatus,
  TaskRunnerLaunchProfile,
  TaskRunnerStatus,
  AgentTaskContextRef,
  AgentTaskAttachment,
  AgentTaskCommentKind,
  AgentTaskMessageKind,
  AgentTaskQuestionStatus,
  AgentTaskRunStatus,
  AgentTaskStage,
  TaskRunSelection,
  TaskSourceFolder,
} from '@provon/tasks/tasks';
import { organizations, projects } from './tenancy.js';

export const disabledAgentProviders = sqliteTable(
  'disabled_agent_providers',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    agent: text('agent').notNull(),
  },
  (table) => ({ pk: primaryKey({ columns: [table.organizationId, table.agent] }) }),
);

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
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    deviceId: text('device_id').notNull(),
    deviceName: text('device_name').notNull(),
    agent: text('agent').notNull(),
    agentVersion: text('agent_version'),
    status: text('status').$type<TaskRunnerStatus>().notNull().default('online'),
    capabilities: text('capabilities', { mode: 'json' })
      .$type<TaskRunnerCapabilities>()
      .notNull()
      .default({ models: [], model_discovery: { source: 'fallback', reason: 'Not reported.' } }),
    acceptingTasks: integer('accepting_tasks', { mode: 'boolean' }).notNull().default(true),
    launchProfile: text('launch_profile', { mode: 'json' })
      .$type<TaskRunnerLaunchProfile>()
      .notNull()
      .default({ command: null, arguments: [] }),
    credentialKeyId: text('credential_key_id').notNull().default(''),
    agentCredentialKeyId: text('agent_credential_key_id'),
    disconnectedAt: integer('disconnected_at'),
    maxConcurrentTasks: integer('max_concurrent_tasks').notNull().default(1),
    wakeSeq: integer('wake_seq').notNull().default(0),
    lastSeenAt: integer('last_seen_at').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    orgDeviceAgentUnique: uniqueIndex('idx_task_runners_org_device_agent').on(
      table.organizationId,
      table.deviceId,
      table.agent,
    ),
    orgStatusIdx: index('idx_task_runners_org_status').on(table.organizationId, table.status),
  }),
);

export const taskRunnerChecks = sqliteTable(
  'task_runner_checks',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    runnerId: text('runner_id')
      .notNull()
      .references(() => taskRunners.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    status: text('status').$type<TaskRunnerCheckStatus>().notNull().default('pending'),
    result: text('result', { mode: 'json' }).$type<TaskRunnerCheckResult>(),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    completedAt: integer('completed_at'),
  },
  (table) => ({
    runnerCreatedIdx: index('idx_task_runner_checks_runner_created').on(
      table.runnerId,
      table.createdAt,
    ),
    runnerStatusUpdatedIdx: index('idx_task_runner_checks_runner_status_updated').on(
      table.runnerId,
      table.status,
      table.updatedAt,
    ),
  }),
);

export const agentTasks = sqliteTable(
  'agent_tasks',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    prompt: text('prompt').notNull(),
    attachments: text('attachments', { mode: 'json' })
      .$type<AgentTaskAttachment[]>()
      .notNull()
      .default([]),
    contextRefs: text('context_refs', { mode: 'json' })
      .$type<AgentTaskContextRef[]>()
      .notNull()
      .default([]),
    sourceFolders: text('source_folders', { mode: 'json' }).$type<TaskSourceFolder[]>().notNull(),
    stage: text('stage').$type<AgentTaskStage>().notNull(),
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
    resumeAgentSessionId: text('resume_agent_session_id'),
    agentSessionId: text('agent_session_id'),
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
      columns: [table.runnerId],
      foreignColumns: [taskRunners.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    queueIdx: index('idx_agent_task_runs_runner_status_created').on(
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
    attachments: text('attachments', { mode: 'json' })
      .$type<AgentTaskAttachment[]>()
      .notNull()
      .default([]),
    replyToCommentId: text('reply_to_comment_id'),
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

export const agentTaskQueuedFollowUps = sqliteTable(
  'agent_task_queued_follow_ups',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    taskId: text('task_id').notNull(),
    authorType: text('author_type').notNull(),
    authorId: text('author_id').notNull(),
    body: text('body').notNull(),
    attachments: text('attachments', { mode: 'json' })
      .$type<AgentTaskAttachment[]>()
      .notNull()
      .default([]),
    selection: text('selection', { mode: 'json' }).$type<TaskRunSelection>(),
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
    taskCreatedIdx: index('idx_agent_task_queued_follow_ups_task_created').on(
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
    answerAttachments: text('answer_attachments', { mode: 'json' })
      .$type<AgentTaskAttachment[]>()
      .notNull()
      .default([]),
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
