import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { MCP_CATALOG_VERSION } from './mcp.js';
import { seedPlaygroundData } from './playground.js';

describe('seedPlaygroundData', () => {
  it('seeds multiple playgrounds with varied models, params and message shapes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-pg-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_pg';
    const projectId = 'pro_demo_pg';
    const anchorMs = Date.UTC(2026, 9, 10, 12, 0, 0);

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);

      const result = await seedPlaygroundData({
        db,
        projectId,
        anchorMs,
      });

      expect(result).toMatchObject({
        playgrounds: 3,
        runs: 6,
        executions: 6,
        events: 28,
      });

      const playgrounds = await db.select().from(metaSchema.playgrounds);
      expect(playgrounds).toHaveLength(3);

      const runs = await db.select().from(metaSchema.playgroundAgents);
      expect(runs).toHaveLength(6);

      const executions = await db.select().from(metaSchema.agentExecutions);
      expect(executions).toHaveLength(6);
      const completedExecutions = executions.filter(
        (execution) => execution.status === 'completed',
      );
      const failedExecutions = executions.filter((execution) => execution.status === 'failed');
      expect(completedExecutions).toHaveLength(5);
      expect(failedExecutions).toHaveLength(1);
      expect(
        completedExecutions.every(
          (execution) =>
            execution.finalOutput !== null &&
            execution.startedAt !== null &&
            execution.completedAt !== null &&
            execution.completedAt >= execution.startedAt,
        ),
      ).toBe(true);
      expect(failedExecutions[0]?.error).toBe('Model returned no completion.');

      const executionEvents = await db.select().from(metaSchema.agentExecutionEvents);
      expect(executionEvents).toHaveLength(28);

      // Each execution owns an append-only, zero-based event trace.
      const agentIds = new Set(runs.map((run) => run.id));
      const executionIds = new Set(executions.map((execution) => execution.id));
      for (const execution of executions) {
        expect(agentIds.has(execution.agentId)).toBe(true);
        const trace = executionEvents
          .filter((event) => event.executionId === execution.id)
          .sort((a, b) => a.sequence - b.sequence);
        expect(trace[0]?.kind).toBe('execution.started');
        expect(trace.map((event) => event.sequence)).toEqual(trace.map((_, index) => index));
      }
      expect(executionEvents.every((event) => executionIds.has(event.executionId))).toBe(true);

      // Models vary across the canvas.
      const models = new Set(runs.map((run) => run.model));
      expect(models.size).toBeGreaterThanOrEqual(4);

      // Generation params vary.
      const temperatures = new Set(runs.map((run) => run.request.params.temperature));
      expect(temperatures.size).toBeGreaterThanOrEqual(3);

      // Multi-turn contexts are present.
      const multiTurn = runs.filter((run) => run.request.messages.length > 1);
      expect(multiTurn.length).toBeGreaterThanOrEqual(2);

      // Tool selection is canvas-scoped: every canvas keeps web_search enabled,
      // and tool-heavy canvases additionally enable federated catalog tools.
      expect(playgrounds.every((pg) => pg.enabledTools.includes('web_search'))).toBe(true);
      const canvasesWithFederatedTools = playgrounds.filter((pg) =>
        pg.enabledTools.includes('search_provon_docs'),
      );
      expect(canvasesWithFederatedTools.length).toBeGreaterThanOrEqual(1);

      // Every execution snapshot carries exactly its canvas's enabled tool set
      // at run time, pinned to the project's current catalog version.
      for (const execution of executions) {
        const agent = runs.find((run) => run.id === execution.agentId);
        expect(agent).toBeDefined();
        const canvas = playgrounds.find((pg) => pg.id === agent!.playgroundId);
        expect(canvas).toBeDefined();
        const snapshotToolNames = execution.snapshot.tools.map((tool) => tool.name).sort();
        expect(snapshotToolNames).toEqual([...canvas!.enabledTools].sort());
        expect(
          execution.snapshot.tools.every((tool) => tool.catalog_version === MCP_CATALOG_VERSION),
        ).toBe(true);
      }

      // Every run belongs to a seeded playground.
      const pgIds = new Set(playgrounds.map((pg) => pg.id));
      for (const run of runs) {
        expect(pgIds.has(run.playgroundId)).toBe(true);
      }
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
