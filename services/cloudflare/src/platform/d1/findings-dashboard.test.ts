import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { DrizzleFindingStore } from '@provon/meta-store/findings/finding-store';
import type {
  DashboardQueryExecutionResult,
  DashboardQueryService,
  DashboardQueryWidgetDefinition,
} from '@provon/observability/dashboards/query-service';
import { createWorkerMetaDb } from './meta-db.js';
import { FindingsDashboardQueryService } from '@provon/api/dashboards/findings-query-service';
import { ViewRoutingDashboardQueryService } from '@provon/api/dashboards/view-routing-query-service';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

/**
 * A no-op spans service that returns a single canned row per widget. This
 * proves ViewRouting forwards spans-view widgets to the spans delegate without
 * breaking org-scoped resolution; it does not need a real R2/SQL backend.
 */
function fakeSpansService(): DashboardQueryService {
  return {
    maxConcurrentWidgets: 1,
    async executeWidgetsWithPriorRange(
      projectId: string,
      widgets: DashboardQueryWidgetDefinition[],
      startMs: number,
      endMs: number,
    ): Promise<DashboardQueryExecutionResult> {
      return {
        widgets: widgets.map((widget, i) => ({
          widget,
          index: i,
          status: 'success' as const,
          durationMs: 1,
          result: {
            rows: [
              {
                metric_value: 42,
                projectId,
                windowStartMs: startMs,
                windowEndMs: endMs,
              },
            ],
          },
        })),
        aborted: false,
        durationMs: 1,
      };
    },
  };
}

function findingWidget(
  id: string,
  overrides: Partial<DashboardQueryWidgetDefinition['query']> = {},
): DashboardQueryWidgetDefinition {
  return {
    id,
    title: id,
    query: {
      view: 'findings',
      shape: 'single',
      metric: 'open_findings',
      ...overrides,
    },
  };
}

async function seedProject(): Promise<string> {
  const client = env.PROVON_META_DB;
  const orgId = `org_fw_${crypto.randomUUID().replace(/-/g, '')}`;
  const projectId = `proj_fw_${crypto.randomUUID().replace(/-/g, '')}`;
  const now = Date.now();
  await client
    .prepare(
      `INSERT INTO organizations (id, slug, name, kind, created_at, updated_at)
       VALUES (?, ?, ?, 'standard', ?, ?)`,
    )
    .bind(orgId, `fw-${orgId.slice(-8)}`, 'Findings Worker Test', now, now)
    .run();
  await client
    .prepare(
      `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at)
       VALUES (?, ?, ?, 'Findings Worker Test', ?, ?)`,
    )
    .bind(projectId, orgId, `fw-proj-${projectId.slice(-8)}`, now, now)
    .run();
  return projectId;
}

interface SeedFinding {
  key: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  lastSeenAt: number;
  conversationId: string;
  impactCount?: number;
}

async function seedFinding(projectId: string, finding: SeedFinding): Promise<void> {
  const client = env.PROVON_META_DB;
  const id = `finding_fw_${finding.key}`;
  const now = Date.now();
  await client
    .prepare(
      `INSERT INTO findings (
        project_id, id, cluster_fingerprint, fingerprint_version, title, summary,
        root_cause_summary, suggested_fix, evidence_json, confidence, metadata_json,
        severity, score, regression_priority, severity_rank, impact_count,
        stage, category_key, admission_source, review_status, resolution_status,
        first_seen_at, last_seen_at,
        diagnostic_anchor_json, evidence_window_json, analysis_revision,
        evidence_snapshot_revision, evidence_through_ms, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, '[]', 0.8, '{}', ?, 0.8, 0, ?, ?,
        NULL, 'runtime-interruption', 'deterministic', 'unreviewed', 'unresolved',
        ?, ?, NULL, ?, 'fw-test', NULL, ?, ?, ?)`,
    )
    .bind(
      projectId,
      id,
      `cluster_fw_${finding.key}`,
      '1',
      `Finding ${finding.key}`,
      finding.severity,
      finding.severity === 'critical'
        ? 5
        : finding.severity === 'high'
          ? 4
          : finding.severity === 'medium'
            ? 3
            : finding.severity === 'low'
              ? 2
              : 1,
      finding.impactCount ?? 1,
      finding.lastSeenAt,
      finding.lastSeenAt,
      JSON.stringify({
        startMs: finding.lastSeenAt - 60_000,
        endMs: finding.lastSeenAt,
        conversationIds: [finding.conversationId],
      }),
      finding.lastSeenAt,
      now,
      now,
    )
    .run();
  await client
    .prepare(
      `INSERT INTO finding_conversations (
        project_id, finding_id, conversation_id, latest_trace_id,
        detection_timestamps_json, trimmed_detection_count, last_detected_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(
      projectId,
      id,
      finding.conversationId,
      `trace_fw_${finding.key}`,
      JSON.stringify([finding.lastSeenAt]),
      finding.lastSeenAt,
    )
    .run();
}

describe('Findings dashboard on Cloudflare Worker (D1)', () => {
  it('routes findings-view widgets to FindingsDashboardQueryService and applies time-window filtering', async () => {
    const metaDb = createWorkerMetaDb(env);
    const findingStore = new DrizzleFindingStore(metaDb);
    const projectId = await seedProject();

    // Seed findings at different recency:
    // - 1h ago (visible in 24h and 30d)
    // - 10 days ago (visible in 30d, NOT in 24h)
    // - 40 days ago (NOT in 24h, NOT in 30d — outside the 30-day window)
    await seedFinding(projectId, {
      key: 'recent-critical',
      severity: 'critical',
      lastSeenAt: NOW - 1 * 60 * 60 * 1000,
      conversationId: 'conv-recent',
    });
    await seedFinding(projectId, {
      key: 'mid-high',
      severity: 'high',
      lastSeenAt: NOW - 10 * DAY,
      conversationId: 'conv-mid',
    });
    await seedFinding(projectId, {
      key: 'stale-medium',
      severity: 'medium',
      lastSeenAt: NOW - 40 * DAY,
      conversationId: 'conv-stale',
    });

    const service = new ViewRoutingDashboardQueryService({
      spans: fakeSpansService(),
      findings: new FindingsDashboardQueryService(findingStore),
    });

    // Widget 1: open-findings summary (breakdown by severity, queue=active)
    // Widget 2: spans metric (should route to fake spans service)
    const widgets: DashboardQueryWidgetDefinition[] = [
      findingWidget('open-findings', {
        shape: 'breakdown',
        dimensions: ['severity'],
        filters: [{ column: 'queue', operator: 'eq', value: 'active' }],
      }),
      findingWidget('spans-metric', {
        view: 'spans',
        shape: 'single',
        metric: 'total_conversations',
      }),
    ];

    // 24h window: only recent-critical should be included.
    const endMs = NOW;
    const start24h = NOW - DAY;
    const result24h = await service.executeWidgetsWithPriorRange(
      projectId,
      widgets,
      start24h,
      endMs,
    );
    expect(result24h.widgets).toHaveLength(2);

    const findings24h = result24h.widgets[0]!;
    expect(findings24h.status).toBe('success');
    const rows24h = (findings24h as { result: { rows: Record<string, unknown>[] } }).result.rows;
    const total24h = rows24h.reduce((sum, r) => sum + (r.metric_value as number), 0);
    expect(total24h).toBe(1);
    expect(rows24h.map((r) => r.severity)).toEqual(['critical']);

    const spans24h = result24h.widgets[1]!;
    expect(spans24h.status).toBe('success');
    const spansRows = (spans24h as { result: { rows: Record<string, unknown>[] } }).result.rows;
    expect(spansRows[0]?.metric_value).toBe(42);

    // 30d window: recent-critical + mid-high should be included.
    const start30d = NOW - 30 * DAY;
    const result30d = await service.executeWidgetsWithPriorRange(
      projectId,
      widgets,
      start30d,
      endMs,
    );
    const findings30d = result30d.widgets[0]!;
    const rows30d = (findings30d as { result: { rows: Record<string, unknown>[] } }).result.rows;
    const total30d = rows30d.reduce((sum, r) => sum + (r.metric_value as number), 0);
    expect(total30d).toBe(2);
    const severities = rows30d.map((r) => r.severity).sort();
    expect(severities).toEqual(['critical', 'high']);

    // stale-medium (40d ago) must NOT appear in either window.
    for (const rows of [rows24h, rows30d]) {
      expect(rows.find((r) => r.severity === 'medium')).toBeUndefined();
    }
  });

  it('returns an explicit error for an unregistered view rather than silently routing it', async () => {
    const metaDb = createWorkerMetaDb(env);
    const findingStore = new DrizzleFindingStore(metaDb);
    const projectId = await seedProject();
    const service = new ViewRoutingDashboardQueryService({
      spans: fakeSpansService(),
      findings: new FindingsDashboardQueryService(findingStore),
    });

    // Negative runtime boundary: the view union only enumerates registered views,
    // so an out-of-union discriminant cannot be written as a typed literal.
    // Start from a fully typed widget and replace the discriminant at runtime to
    // exercise the explicit "no registered service" branch; this is a deliberate
    // invalid-input fixture, not a production data shape.
    const unknownWidget = findingWidget('unregistered-view');
    Object.defineProperty(unknownWidget.query, 'view', { value: 'unknown-view' });

    const result = await service.executeWidgetsWithPriorRange(
      projectId,
      [unknownWidget],
      NOW - DAY,
      NOW,
    );
    const failure = result.widgets[0];
    expect(failure?.status).toBe('error');
    if (failure?.status !== 'error') throw new Error('expected a failed widget execution');
    const failureMessage =
      failure.error instanceof Error ? failure.error.message : String(failure.error);
    expect(failureMessage).toMatch(/No dashboard query service/);
  });
});
