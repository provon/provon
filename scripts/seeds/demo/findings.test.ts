import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { createMetaDb, metaSchema } from '@provon/meta-store/db/meta-db';
import { DrizzleFindingStore } from '@provon/meta-store/findings/finding-store';
import { describe, expect, it } from 'vitest';
import { applyMetaDbMigrations } from '../../../services/node-server/src/platform/libsql/migrations/meta.js';
import { seedWorkspace } from './meta.js';
import { seedFindings } from './findings.js';
import { buildDemoReports } from './telemetry.js';

describe('seedFindings', () => {
  it('writes coherent Work Agent findings through the observation-scoped analysis aggregate', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'provon-demo-findings-'));
    const client = createClient({ url: `file:${join(directory, 'meta.db')}` });
    const db = createMetaDb(client);
    const organizationId = 'org_demo_findings';
    const projectId = 'pro_demo_findings';
    const anchorMs = Date.UTC(2026, 9, 10, 0, 0, 0);

    try {
      await applyMetaDbMigrations(client);
      await seedWorkspace(db, organizationId, projectId);

      const reports = buildDemoReports(anchorMs);
      await expect(seedFindings(db, projectId, reports)).resolves.toMatchObject({
        findings: 4,
        unreviewed: 4,
        confirmed: 0,
        dismissed: 0,
        workItems: 0,
      });

      const seededFindings = await db.select().from(metaSchema.findings);
      expect(seededFindings).toHaveLength(4);

      // Every finding must anchor to a real failing telemetry trace and span.
      const realTraceIds = new Set(
        reports.flatMap((report) => report.report.runs.map((run) => run.trace_id)),
      );
      const realSpanIds = new Set(
        reports.flatMap((report) => report.spans.map((span) => span.span_id)),
      );
      const failedTraceIds = new Set(
        reports.flatMap((report) =>
          report.report.runs
            .filter((run) => {
              const verdict = report.report.verdicts.find(
                (item) => item.task_run_id === run.task_run_id,
              );
              const rootError = report.spans.some(
                (span) => span.span_id === run.root_span_id && span.status === 'ERROR',
              );
              return verdict?.passed === false && rootError;
            })
            .map((run) => run.trace_id),
        ),
      );
      for (const finding of seededFindings) {
        const anchor = finding.diagnosticAnchorJson;
        expect(anchor, `diagnostic anchor for ${finding.id}`).not.toBeNull();
        expect(realTraceIds.has(anchor!.traceId!), 'anchor trace must exist').toBe(true);
        expect(realSpanIds.has(anchor!.spanId!), 'anchor span must exist').toBe(true);
        expect(failedTraceIds.has(anchor!.traceId!), 'anchor trace must be a failing run').toBe(
          true,
        );
        expect(finding.reviewStatus).toBe('unreviewed');
        expect(finding.resolutionStatus).toBe('unresolved');
      }

      const severityCounts = countBy(seededFindings, (finding) => finding.severity);
      expect(severityCounts).toEqual({ critical: 1, high: 3 });

      const relations = await new DrizzleFindingStore(db).listCurrentCausalRelations(
        projectId,
        seededFindings.map((finding) => finding.id),
      );
      expect(relations).toHaveLength(0);

      const handoffs = await db.select().from(metaSchema.findingHandoffs);
      expect(handoffs).toHaveLength(0);
      const workItems = await db.select().from(metaSchema.findingWorkItems);
      expect(workItems).toHaveLength(0);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

function countBy<T>(items: readonly T[], pick: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = pick(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}
