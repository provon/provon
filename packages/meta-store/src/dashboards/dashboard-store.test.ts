import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient, type Client } from '@libsql/client';
import type { SqlExecutor } from '@provon/meta-store/sql/executor';
import {
  DEFAULT_DASHBOARD,
  DEFAULT_SYSTEM_TOPOLOGY_WIDGET,
  DEFAULT_PROJECT_DASHBOARD_NAME,
} from '@provon/observability/dashboards/template';
import { describe, expect, it } from 'vitest';
import { createMetaDb } from '../db/meta-db.js';
import {
  createProjectDashboard,
  deleteProjectDashboard,
  getProjectDashboard,
  getProjectDashboardOverview,
  listProjectDashboards,
  prepareInitialProjectDashboard,
  setProjectDefaultDashboard,
  updateProjectDashboard,
} from './dashboard-store.js';

describe('project dashboard store', () => {
  it('normalizes the initial dashboard through the published observability template', () => {
    const prepared = prepareInitialProjectDashboard({ projectId: 'project_1', now: 0 });
    expect(prepared.widgets).toHaveLength(DEFAULT_DASHBOARD.widgets.length);
  });

  it('seeds topology first and persists duplication, reordering and removal', async () => {
    const client = createDashboardTestClient();
    try {
      await createDashboardSchema(client);
      await seedProject(client);
      const db = createMetaDb(client as SqlExecutor);
      const list = await listProjectDashboards(db, 'project_1');
      const id = list.defaultDashboardId!;
      expect(
        (await getProjectDashboard(db, { projectId: 'project_1', dashboardId: id }))?.definition
          .widgets,
      ).toEqual(DEFAULT_DASHBOARD.widgets);
      const copy = await createProjectDashboard(db, {
        projectId: 'project_1',
        sourceDashboardId: id,
      });
      expect(copy.definition.widgets[0]).toEqual(DEFAULT_SYSTEM_TOPOLOGY_WIDGET);
      const remainingWidgets = DEFAULT_DASHBOARD.widgets.filter(
        (widget) => widget.kind !== 'system-topology',
      );
      const reordered = [
        remainingWidgets[0]!,
        DEFAULT_SYSTEM_TOPOLOGY_WIDGET,
        ...remainingWidgets.slice(1),
      ];
      await updateProjectDashboard(db, {
        projectId: 'project_1',
        dashboardId: id,
        definition: { widgets: reordered },
      });
      expect(
        (await getProjectDashboardOverview(db, { projectId: 'project_1' })).dashboard?.definition
          .widgets,
      ).toEqual(reordered);
      await updateProjectDashboard(db, {
        projectId: 'project_1',
        dashboardId: id,
        definition: { widgets: remainingWidgets },
      });
      expect(
        (await getProjectDashboardOverview(db, { projectId: 'project_1' })).dashboard?.definition
          .widgets,
      ).toEqual(remainingWidgets);
    } finally {
      client.close();
    }
  });
  it('persists, reads and duplicates presentation using only kind/config columns', async () => {
    const client = createDashboardTestClient();
    try {
      await createDashboardSchema(client);
      await seedProject(client);
      const db = createMetaDb(client as SqlExecutor);
      const widget = {
        kind: 'query' as const,
        id: 'goal',
        title: 'Request goal',
        layout: { columnSpan: 4 as const, rowSpan: 2 as const },
        config: {
          query: { view: 'spans' as const, shape: 'single' as const, metric: 'total_traces' },
          presentation: {
            display: 'radial' as const,
            goal: { target: 100, label: 'Requests' },
            icon: { url: '/icons/requests.svg' },
          },
        },
      };
      const created = await createProjectDashboard(db, {
        projectId: 'project_1',
        name: 'Goal',
        definition: { widgets: [widget] },
      });
      const stored = await client.execute({
        sql: 'SELECT kind, config FROM dashboard_widgets WHERE dashboard_id = ? AND id = ?',
        args: [created.id, widget.id],
      });
      expect(stored.rows[0]?.kind).toBe('query');
      expect(JSON.parse(String(stored.rows[0]?.config))).toEqual(widget.config);
      const read = await getProjectDashboard(db, {
        projectId: 'project_1',
        dashboardId: created.id,
      });
      expect(read?.definition.widgets).toEqual([widget]);
      const copy = await createProjectDashboard(db, {
        projectId: 'project_1',
        sourceDashboardId: created.id,
        name: 'Copy',
      });
      expect(copy.definition.widgets).toEqual([widget]);
      const columns = await client.execute('PRAGMA table_info(dashboard_widgets)');
      expect(columns.rows.map((row) => row.name)).not.toContain('presentation');
      expect(columns.rows.map((row) => row.name)).not.toContain('visual');
    } finally {
      client.close();
    }
  });

  it('saves, duplicates and removes search widgets without reseeding them', async () => {
    const client = createDashboardTestClient();
    await createDashboardSchema(client);
    await seedProject(client);
    const db = createMetaDb(client as SqlExecutor);
    const list = await listProjectDashboards(db, 'project_1');
    const id = list.defaultDashboardId!;
    const search = {
      kind: 'search' as const,
      id: 'search',
      title: 'Find users',
      layout: { columnSpan: 6 as const, rowSpan: 1 as const },
      config: { defaultMode: 'user-id' as const },
    };
    const saved = await updateProjectDashboard(db, {
      projectId: 'project_1',
      dashboardId: id,
      definition: { widgets: [search] },
    });
    expect(saved?.definition.widgets).toEqual([search]);
    const copy = await createProjectDashboard(db, {
      projectId: 'project_1',
      name: 'Copy',
      sourceDashboardId: id,
    });
    expect(copy.definition.widgets).toEqual([search]);
    await updateProjectDashboard(db, {
      projectId: 'project_1',
      dashboardId: id,
      definition: { widgets: [] },
    });
    expect(
      (await getProjectDashboard(db, { projectId: 'project_1', dashboardId: id }))?.definition
        .widgets,
    ).toEqual([]);
    client.close();
  });
  it('materializes the project default dashboard with persisted widget rows', async () => {
    const client = createDashboardTestClient();
    await createDashboardSchema(client);
    await seedProject(client);
    const db = createMetaDb(client as SqlExecutor);

    const list = await listProjectDashboards(db, 'project_1');
    const dashboard = await getProjectDashboard(db, {
      projectId: 'project_1',
      dashboardId: list.defaultDashboardId!,
    });
    const overview = await getProjectDashboardOverview(db, { projectId: 'project_1' });

    expect(list.dashboards).toHaveLength(1);
    expect(list.dashboards[0]).toMatchObject({
      id: list.defaultDashboardId,
      name: DEFAULT_PROJECT_DASHBOARD_NAME,
      isDefault: true,
      widgetCount: DEFAULT_DASHBOARD.widgets.length,
    });
    expect(dashboard?.definition.widgets).toHaveLength(DEFAULT_DASHBOARD.widgets.length);
    expect(overview.dashboard).toEqual(dashboard);
  });

  it('does not replace an explicitly missing dashboard with the project default', async () => {
    const client = createDashboardTestClient();
    await createDashboardSchema(client);
    await seedProject(client);
    const db = createMetaDb(client as SqlExecutor);

    const overview = await getProjectDashboardOverview(db, {
      projectId: 'project_1',
      dashboardId: 'missing_dashboard',
    });

    expect(overview.dashboards).toHaveLength(1);
    expect(overview.defaultDashboardId).toBeTruthy();
    expect(overview.dashboard).toBeNull();
  });

  it('creates a custom dashboard without stealing the default pointer', async () => {
    const client = createDashboardTestClient();
    await createDashboardSchema(client);
    await seedProject(client);
    const db = createMetaDb(client as SqlExecutor);
    await listProjectDashboards(db, 'project_1');
    const initialDefaultDashboardId = (await listProjectDashboards(db, 'project_1'))
      .defaultDashboardId;

    const created = await createProjectDashboard(db, {
      projectId: 'project_1',
      name: 'Latency',
      definition: { widgets: [DEFAULT_DASHBOARD.widgets[0]!] },
    });
    let list = await listProjectDashboards(db, 'project_1');
    expect(list.dashboards.map((dashboard) => dashboard.name)).toEqual([
      DEFAULT_PROJECT_DASHBOARD_NAME,
      'Latency',
    ]);
    expect(list.defaultDashboardId).toBe(initialDefaultDashboardId);
    expect(created.id).toMatch(/^obdb[a-z0-9]+$/);

    list = (await setProjectDefaultDashboard(db, {
      projectId: 'project_1',
      dashboardId: created.id,
    }))!;
    expect(list.defaultDashboardId).toBe(created.id);
  });

  it('falls back to another dashboard when the default is deleted', async () => {
    const client = createDashboardTestClient();
    await createDashboardSchema(client);
    await seedProject(client);
    const db = createMetaDb(client as SqlExecutor);
    await listProjectDashboards(db, 'project_1');
    const seededDefaultId = (await listProjectDashboards(db, 'project_1')).defaultDashboardId!;
    const created = await createProjectDashboard(db, {
      projectId: 'project_1',
      name: 'Errors',
      setDefault: true,
    });

    const list = await deleteProjectDashboard(db, {
      projectId: 'project_1',
      dashboardId: created.id,
    });

    expect(list?.dashboards).toHaveLength(1);
    expect(list?.defaultDashboardId).toBe(seededDefaultId);
  });
});

function createDashboardTestClient(): Client {
  return createClient({
    url: `file:${join(tmpdir(), `provon-dashboard-store-${randomUUID()}.db`)}`,
  });
}

async function createDashboardSchema(client: Client): Promise<void> {
  await client.execute(`
    CREATE TABLE organizations (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      kind TEXT DEFAULT 'standard' NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )
  `);
  await client.execute(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id),
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT DEFAULT '' NOT NULL,
      raw_payload_retention_days INTEGER DEFAULT 30 NOT NULL,
      archive_enabled INTEGER DEFAULT 1 NOT NULL,
      default_dashboard_id TEXT,
      activated_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )
  `);
  await client.execute(`
    CREATE TABLE dashboards (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON UPDATE cascade ON DELETE cascade,
      name TEXT NOT NULL,
      description TEXT DEFAULT '' NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      deleted_at INTEGER
    )
  `);
  await client.execute(`
    CREATE TABLE dashboard_widgets (
      id TEXT NOT NULL,
      dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON UPDATE cascade ON DELETE cascade,
      project_id TEXT NOT NULL REFERENCES projects(id) ON UPDATE cascade ON DELETE cascade,
      title TEXT NOT NULL,
      kind TEXT NOT NULL,
      layout TEXT DEFAULT '{"columnSpan":3,"rowSpan":1}' NOT NULL,
      config TEXT NOT NULL,
      position INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (dashboard_id, id)
    )
  `);
}

async function seedProject(client: Client): Promise<void> {
  await client.execute({
    sql: `INSERT INTO organizations (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    args: ['org_1', 'org-1', 'Org', 1, 1],
  });
  await client.execute({
    sql: `INSERT INTO projects (id, org_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    args: ['project_1', 'org_1', 'project-1', 'Project', 1, 1],
  });
}
