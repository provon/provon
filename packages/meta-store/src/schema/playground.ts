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
  AgentExecutionLimits,
  AgentExecutionMetrics,
  AgentExecutionSnapshot,
  AgentExecutionStatus,
  AgentExecutionEventKind,
  PlaygroundAgentRequest,
  PlaygroundJsonValue,
} from '@provon/playground/playground';
import { projects } from './tenancy.js';

export const playgrounds = sqliteTable(
  'playgrounds',
  {
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    id: text('id').notNull(),
    label: text('label').notNull().default(''),
    enabledTools: text('enabled_tools', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(['web_search']),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    updatedIdx: index('idx_playgrounds_project_updated').on(table.projectId, table.updatedAt),
  }),
);

export const playgroundAgents = sqliteTable(
  'playground_agents',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    playgroundId: text('playground_id').notNull(),
    model: text('model').notNull(),
    request: text('request', { mode: 'json' })
      .$type<PlaygroundAgentRequest>()
      .notNull()
      .default({ messages: [], params: {} }),
    executionLimits: text('execution_limits', { mode: 'json' })
      .$type<AgentExecutionLimits>()
      .notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    playgroundFk: foreignKey({
      columns: [table.projectId, table.playgroundId],
      foreignColumns: [playgrounds.projectId, playgrounds.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    playgroundIdx: index('idx_playground_agents_project_playground').on(
      table.projectId,
      table.playgroundId,
      table.createdAt,
    ),
    modelIdx: index('idx_playground_agents_project_model').on(table.projectId, table.model),
  }),
);

export const agentExecutions = sqliteTable(
  'agent_executions',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    agentId: text('agent_id').notNull(),
    status: text('status').$type<AgentExecutionStatus>().notNull(),
    snapshot: text('snapshot', { mode: 'json' }).$type<AgentExecutionSnapshot>().notNull(),
    metrics: text('metrics', { mode: 'json' }).$type<AgentExecutionMetrics>().notNull(),
    finalOutput: text('final_output'),
    error: text('error'),
    createdAt: integer('created_at').notNull(),
    startedAt: integer('started_at'),
    completedAt: integer('completed_at'),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    agentFk: foreignKey({
      columns: [table.projectId, table.agentId],
      foreignColumns: [playgroundAgents.projectId, playgroundAgents.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    agentCreatedIdx: index('idx_agent_executions_project_agent_created').on(
      table.projectId,
      table.agentId,
      table.createdAt,
    ),
    statusIdx: index('idx_agent_executions_project_status').on(table.projectId, table.status),
  }),
);

export const agentExecutionEvents = sqliteTable(
  'agent_execution_events',
  {
    projectId: text('project_id').notNull(),
    id: text('id').notNull(),
    executionId: text('execution_id').notNull(),
    sequence: integer('sequence').notNull(),
    kind: text('kind').$type<AgentExecutionEventKind>().notNull(),
    payload: text('payload', { mode: 'json' })
      .$type<Record<string, PlaygroundJsonValue>>()
      .notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.projectId, table.id] }),
    executionFk: foreignKey({
      columns: [table.projectId, table.executionId],
      foreignColumns: [agentExecutions.projectId, agentExecutions.id],
    })
      .onDelete('cascade')
      .onUpdate('cascade'),
    sequenceUnique: uniqueIndex('idx_agent_execution_events_sequence_unique').on(
      table.projectId,
      table.executionId,
      table.sequence,
    ),
  }),
);
