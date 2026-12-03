import type { PlaygroundDb } from '../db/scopes.js';
import { and, asc, desc, eq } from 'drizzle-orm';
import {
  createAgentExecutionEventId,
  createAgentExecutionId,
  createPlaygroundAgentId,
  createPlaygroundId,
} from '@provon/playground/playground-ids';
import {
  DEFAULT_AGENT_EXECUTION_LIMITS,
  defaultPlaygroundEnabledTools,
  normalizeEnabledToolNames,
  type AgentExecution,
  type AgentExecutionEvent,
  type CreateAgentExecutionInput,
  type CreatePlaygroundAgentInput,
  type CreatePlaygroundInput,
  type AppendAgentExecutionEventInput,
  type Playground,
  type PlaygroundAgent,
  type PlaygroundStore,
  type UpdateAgentExecutionInput,
  type UpdatePlaygroundAgentInput,
  type UpdatePlaygroundInput,
} from '@provon/playground/playground';
import {
  agentExecutionEvents,
  agentExecutions,
  playgroundAgents,
  playgrounds,
} from '../schema/index.js';

export class DrizzlePlaygroundStore implements PlaygroundStore {
  constructor(private readonly db: PlaygroundDb) {}

  async createPlayground(input: CreatePlaygroundInput): Promise<Playground> {
    const now = Date.now();
    const playground: Playground = {
      id: createPlaygroundId(),
      project_id: input.projectId,
      label: input.label,
      enabled_tool_names:
        input.enabledToolNames !== undefined
          ? normalizeEnabledToolNames(input.enabledToolNames)
          : defaultPlaygroundEnabledTools(),
      created_at: now,
      updated_at: now,
    };
    await this.db.insert(playgrounds).values(playgroundToRow(playground));
    return playground;
  }

  async getPlayground(projectId: string, playgroundId: string): Promise<Playground | null> {
    const row = await this.db
      .select()
      .from(playgrounds)
      .where(and(eq(playgrounds.projectId, projectId), eq(playgrounds.id, playgroundId)))
      .limit(1)
      .get();
    return row ? rowToPlayground(row) : null;
  }

  async listPlaygrounds(projectId: string): Promise<Playground[]> {
    const rows = await this.db
      .select()
      .from(playgrounds)
      .where(eq(playgrounds.projectId, projectId))
      .orderBy(desc(playgrounds.updatedAt))
      .all();
    return rows.map(rowToPlayground);
  }

  async updatePlayground(
    projectId: string,
    playgroundId: string,
    patch: UpdatePlaygroundInput,
  ): Promise<Playground> {
    const update: Partial<typeof playgrounds.$inferInsert> = { updatedAt: Date.now() };
    if (patch.label !== undefined) update.label = patch.label;
    if (patch.enabledToolNames !== undefined) {
      update.enabledTools = normalizeEnabledToolNames(patch.enabledToolNames);
    }
    await this.db
      .update(playgrounds)
      .set(update)
      .where(and(eq(playgrounds.projectId, projectId), eq(playgrounds.id, playgroundId)));
    const playground = await this.getPlayground(projectId, playgroundId);
    if (!playground) throw new Error(`Playground not found: ${playgroundId}`);
    return playground;
  }

  async deletePlayground(projectId: string, playgroundId: string): Promise<void> {
    await this.db
      .delete(playgrounds)
      .where(and(eq(playgrounds.projectId, projectId), eq(playgrounds.id, playgroundId)));
  }

  async createAgent(input: CreatePlaygroundAgentInput): Promise<PlaygroundAgent> {
    const now = Date.now();
    const agent: PlaygroundAgent = {
      id: createPlaygroundAgentId(),
      playground_id: input.playgroundId,
      project_id: input.projectId,
      model: input.model,
      request: input.request,
      execution_limits: input.executionLimits ?? { ...DEFAULT_AGENT_EXECUTION_LIMITS },
      created_at: now,
      updated_at: now,
    };
    await this.db.insert(playgroundAgents).values(agentToRow(agent));
    return agent;
  }

  async getAgent(projectId: string, agentId: string): Promise<PlaygroundAgent | null> {
    const row = await this.db
      .select()
      .from(playgroundAgents)
      .where(and(eq(playgroundAgents.projectId, projectId), eq(playgroundAgents.id, agentId)))
      .limit(1)
      .get();
    return row ? rowToAgent(row) : null;
  }

  async listAgents(projectId: string, playgroundId: string): Promise<PlaygroundAgent[]> {
    const rows = await this.db
      .select()
      .from(playgroundAgents)
      .where(
        and(
          eq(playgroundAgents.projectId, projectId),
          eq(playgroundAgents.playgroundId, playgroundId),
        ),
      )
      .orderBy(asc(playgroundAgents.createdAt))
      .all();
    return rows.map(rowToAgent);
  }

  async updateAgent(
    projectId: string,
    agentId: string,
    patch: UpdatePlaygroundAgentInput,
  ): Promise<PlaygroundAgent> {
    const update: Partial<typeof playgroundAgents.$inferInsert> = { updatedAt: Date.now() };
    if (patch.model !== undefined) update.model = patch.model;
    if (patch.request !== undefined) update.request = patch.request;
    if (patch.executionLimits !== undefined) update.executionLimits = patch.executionLimits;
    await this.db
      .update(playgroundAgents)
      .set(update)
      .where(and(eq(playgroundAgents.projectId, projectId), eq(playgroundAgents.id, agentId)));
    const agent = await this.getAgent(projectId, agentId);
    if (!agent) throw new Error(`Playground agent not found: ${agentId}`);
    return agent;
  }

  async deleteAgent(projectId: string, agentId: string): Promise<void> {
    await this.db
      .delete(playgroundAgents)
      .where(and(eq(playgroundAgents.projectId, projectId), eq(playgroundAgents.id, agentId)));
  }

  async createExecution(input: CreateAgentExecutionInput): Promise<AgentExecution> {
    const now = Date.now();
    const execution: AgentExecution = {
      id: createAgentExecutionId(),
      project_id: input.projectId,
      agent_id: input.agentId,
      status: 'queued',
      snapshot: input.snapshot,
      metrics: { model_calls: 0, tool_calls: 0, duration_ms: null },
      final_output: null,
      error: null,
      created_at: now,
      started_at: null,
      completed_at: null,
      updated_at: now,
    };
    await this.db.insert(agentExecutions).values(executionToRow(execution));
    return execution;
  }

  async getExecution(projectId: string, executionId: string): Promise<AgentExecution | null> {
    const row = await this.db
      .select()
      .from(agentExecutions)
      .where(and(eq(agentExecutions.projectId, projectId), eq(agentExecutions.id, executionId)))
      .limit(1)
      .get();
    return row ? rowToExecution(row) : null;
  }

  async listExecutions(projectId: string, agentId: string): Promise<AgentExecution[]> {
    const rows = await this.db
      .select()
      .from(agentExecutions)
      .where(and(eq(agentExecutions.projectId, projectId), eq(agentExecutions.agentId, agentId)))
      .orderBy(asc(agentExecutions.createdAt))
      .all();
    return rows.map(rowToExecution);
  }

  async updateExecution(
    projectId: string,
    executionId: string,
    patch: UpdateAgentExecutionInput,
  ): Promise<AgentExecution> {
    const update: Partial<typeof agentExecutions.$inferInsert> = { updatedAt: Date.now() };
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.metrics !== undefined) update.metrics = patch.metrics;
    if (patch.finalOutput !== undefined) update.finalOutput = patch.finalOutput;
    if (patch.error !== undefined) update.error = patch.error;
    if (patch.startedAt !== undefined) update.startedAt = patch.startedAt;
    if (patch.completedAt !== undefined) update.completedAt = patch.completedAt;
    await this.db
      .update(agentExecutions)
      .set(update)
      .where(and(eq(agentExecutions.projectId, projectId), eq(agentExecutions.id, executionId)));
    const execution = await this.getExecution(projectId, executionId);
    if (!execution) throw new Error(`Agent execution not found: ${executionId}`);
    return execution;
  }

  async appendExecutionEvent(input: AppendAgentExecutionEventInput): Promise<AgentExecutionEvent> {
    const event: AgentExecutionEvent = {
      id: createAgentExecutionEventId(),
      project_id: input.projectId,
      execution_id: input.executionId,
      sequence: input.sequence,
      kind: input.kind,
      payload: input.payload,
      created_at: Date.now(),
    };
    await this.db.insert(agentExecutionEvents).values(eventToRow(event));
    return event;
  }

  async listExecutionEvents(
    projectId: string,
    executionId: string,
  ): Promise<AgentExecutionEvent[]> {
    const rows = await this.db
      .select()
      .from(agentExecutionEvents)
      .where(
        and(
          eq(agentExecutionEvents.projectId, projectId),
          eq(agentExecutionEvents.executionId, executionId),
        ),
      )
      .orderBy(asc(agentExecutionEvents.sequence))
      .all();
    return rows.map(rowToEvent);
  }
}

type PlaygroundRow = typeof playgrounds.$inferSelect;
type PlaygroundAgentRow = typeof playgroundAgents.$inferSelect;
type AgentExecutionRow = typeof agentExecutions.$inferSelect;
type AgentExecutionEventRow = typeof agentExecutionEvents.$inferSelect;

function rowToPlayground(row: PlaygroundRow): Playground {
  return {
    id: row.id,
    project_id: row.projectId,
    label: row.label,
    enabled_tool_names: row.enabledTools,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function playgroundToRow(playground: Playground): typeof playgrounds.$inferInsert {
  return {
    projectId: playground.project_id,
    id: playground.id,
    label: playground.label,
    enabledTools: playground.enabled_tool_names,
    createdAt: playground.created_at,
    updatedAt: playground.updated_at,
  };
}

function rowToAgent(row: PlaygroundAgentRow): PlaygroundAgent {
  return {
    id: row.id,
    project_id: row.projectId,
    playground_id: row.playgroundId,
    model: row.model,
    request: row.request,
    execution_limits: row.executionLimits,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

function agentToRow(agent: PlaygroundAgent): typeof playgroundAgents.$inferInsert {
  return {
    projectId: agent.project_id,
    id: agent.id,
    playgroundId: agent.playground_id,
    model: agent.model,
    request: agent.request,
    executionLimits: agent.execution_limits,
    createdAt: agent.created_at,
    updatedAt: agent.updated_at,
  };
}

function rowToExecution(row: AgentExecutionRow): AgentExecution {
  return {
    id: row.id,
    project_id: row.projectId,
    agent_id: row.agentId,
    status: row.status,
    snapshot: row.snapshot,
    metrics: row.metrics,
    final_output: row.finalOutput,
    error: row.error,
    created_at: row.createdAt,
    started_at: row.startedAt,
    completed_at: row.completedAt,
    updated_at: row.updatedAt,
  };
}

function executionToRow(execution: AgentExecution): typeof agentExecutions.$inferInsert {
  return {
    projectId: execution.project_id,
    id: execution.id,
    agentId: execution.agent_id,
    status: execution.status,
    snapshot: execution.snapshot,
    metrics: execution.metrics,
    finalOutput: execution.final_output,
    error: execution.error,
    createdAt: execution.created_at,
    startedAt: execution.started_at,
    completedAt: execution.completed_at,
    updatedAt: execution.updated_at,
  };
}

function rowToEvent(row: AgentExecutionEventRow): AgentExecutionEvent {
  return {
    id: row.id,
    project_id: row.projectId,
    execution_id: row.executionId,
    sequence: row.sequence,
    kind: row.kind,
    payload: row.payload,
    created_at: row.createdAt,
  };
}

function eventToRow(event: AgentExecutionEvent): typeof agentExecutionEvents.$inferInsert {
  return {
    projectId: event.project_id,
    id: event.id,
    executionId: event.execution_id,
    sequence: event.sequence,
    kind: event.kind,
    payload: event.payload,
    createdAt: event.created_at,
  };
}
