import type { DashboardDb } from '../db/scopes.js';
import { and, asc, eq, isNull, notExists } from 'drizzle-orm';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
import {
  type CreateProjectDashboardRequest,
  type DashboardDefinition,
  type DashboardSummary,
  type ProjectDashboard,
  type ProjectDashboardList,
  type ProjectDashboardOverview,
  type UpdateProjectDashboardRequest,
} from '@provon/observability/dashboards/definition';
import {
  DEFAULT_DASHBOARD,
  DEFAULT_PROJECT_DASHBOARD_DESCRIPTION,
  DEFAULT_PROJECT_DASHBOARD_NAME,
} from '@provon/observability/dashboards/template';
import { createProjectDashboardId } from '@provon/observability/dashboards/identity';

import { dashboards, dashboardWidgets, projects } from '../schema/tenancy.js';

type MetaDbBatchItem = Parameters<DashboardDb['batch']>[0][number];
type MetaDbBatch = [MetaDbBatchItem, ...MetaDbBatchItem[]];

export async function listProjectDashboards(
  db: DashboardDb,
  projectId: string,
): Promise<ProjectDashboardList> {
  await ensureProjectDashboardSeeds(db, projectId);
  return readProjectDashboardList(db, projectId);
}

export async function getProjectDashboardOverview(
  db: DashboardDb,
  input: { projectId: string; dashboardId?: string },
): Promise<ProjectDashboardOverview> {
  await ensureProjectDashboardSeeds(db, input.projectId);
  const list = await readProjectDashboardList(db, input.projectId);
  const selected = input.dashboardId
    ? (list.dashboards.find((dashboard) => dashboard.id === input.dashboardId) ?? null)
    : (list.dashboards.find((dashboard) => dashboard.id === list.defaultDashboardId) ??
      list.dashboards[0] ??
      null);
  if (!selected) return { ...list, dashboard: null };

  return {
    ...list,
    dashboard: {
      id: selected.id,
      name: selected.name,
      description: selected.description,
      definition: await getDashboardDefinitionById(db, selected.id),
      createdAt: selected.createdAt,
      updatedAt: selected.updatedAt,
    },
  };
}

async function readProjectDashboardList(
  db: DashboardDb,
  projectId: string,
): Promise<ProjectDashboardList> {
  const defaultDashboardId = await getProjectDefaultDashboardId(db, projectId);
  const rows = await db
    .select({
      id: dashboards.id,
      name: dashboards.name,
      description: dashboards.description,
      createdAt: dashboards.createdAt,
      updatedAt: dashboards.updatedAt,
      widgetId: dashboardWidgets.id,
    })
    .from(dashboards)
    .leftJoin(dashboardWidgets, eq(dashboardWidgets.dashboardId, dashboards.id))
    .where(and(eq(dashboards.projectId, projectId), isNull(dashboards.deletedAt)))
    .orderBy(asc(dashboards.createdAt), asc(dashboardWidgets.position));

  const summaries = new Map<string, DashboardSummary>();
  for (const row of rows) {
    let summary = summaries.get(row.id);
    if (!summary) {
      summary = {
        id: row.id,
        name: row.name,
        description: row.description,
        widgetCount: 0,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        isDefault: row.id === defaultDashboardId,
      };
      summaries.set(row.id, summary);
    }
    if (row.widgetId) summary.widgetCount += 1;
  }

  return {
    dashboards: [...summaries.values()],
    defaultDashboardId,
  };
}

export async function getProjectDashboard(
  db: DashboardDb,
  input: { projectId: string; dashboardId: string },
): Promise<ProjectDashboard | null> {
  await ensureProjectDashboardSeeds(db, input.projectId);
  const row = await selectProjectDashboardRow(db, input);
  if (!row) return null;
  const definition = await getDashboardDefinitionById(db, row.id);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    definition,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createProjectDashboard(
  db: DashboardDb,
  input: { projectId: string } & CreateProjectDashboardRequest,
): Promise<ProjectDashboard> {
  const project = await selectProjectRow(db, input.projectId);
  if (!project) throw new Error('Project not found');

  const sourceDefinition = input.sourceDashboardId
    ? await getProjectDashboard(db, {
        projectId: input.projectId,
        dashboardId: input.sourceDashboardId,
      }).then((dashboard) => {
        if (!dashboard) throw new Error('Source dashboard not found');
        return dashboard.definition;
      })
    : null;

  const definition = normalizeDashboardDefinition(
    input.definition ?? sourceDefinition ?? { widgets: [] },
  );
  // New custom dashboards do not steal the project default pointer unless the
  // caller explicitly asks. The seeded default dashboard already points the
  // project at itself.
  const setDefault = input.setDefault ?? false;

  return insertProjectDashboard(db, {
    id: createProjectDashboardId(),
    projectId: input.projectId,
    name: normalizeDashboardName(input.name, 'Untitled Dashboard'),
    description: normalizeDashboardDescription(input.description),
    definition,
    setDefault,
  });
}

export async function updateProjectDashboard(
  db: DashboardDb,
  input: { projectId: string; dashboardId: string } & UpdateProjectDashboardRequest,
): Promise<ProjectDashboard | null> {
  const current = await selectProjectDashboardRow(db, input);
  if (!current) return null;

  const now = Date.now();
  const definition =
    input.definition === undefined ? null : normalizeDashboardDefinition(input.definition);
  const values = {
    name:
      input.name === undefined ? current.name : normalizeDashboardName(input.name, current.name),
    description:
      input.description === undefined
        ? current.description
        : normalizeDashboardDescription(input.description),
    updatedAt: now,
    deletedAt: null,
  };

  const queries: MetaDbBatch = [
    db
      .update(dashboards)
      .set(values)
      .where(
        and(
          eq(dashboards.id, input.dashboardId),
          eq(dashboards.projectId, input.projectId),
          isNull(dashboards.deletedAt),
        ),
      ),
  ];
  if (definition) {
    queries.push(
      ...dashboardWidgetReplacementQueries(db, {
        projectId: input.projectId,
        dashboardId: input.dashboardId,
        definition,
        now,
      }),
    );
  }
  await db.batch(queries);

  return getProjectDashboard(db, input);
}

export async function deleteProjectDashboard(
  db: DashboardDb,
  input: { projectId: string; dashboardId: string },
): Promise<ProjectDashboardList | null> {
  const current = await selectProjectDashboardRow(db, input);
  if (!current) return null;

  const activeDashboards = await db
    .select({ id: dashboards.id })
    .from(dashboards)
    .where(and(eq(dashboards.projectId, input.projectId), isNull(dashboards.deletedAt)))
    .orderBy(asc(dashboards.createdAt));

  if (activeDashboards.length <= 1) {
    throw new Error('Cannot delete the only dashboard in a project');
  }

  const project = await selectProjectRow(db, input.projectId);
  const nextDefaultDashboardId =
    project?.defaultDashboardId === input.dashboardId
      ? (activeDashboards.find((dashboard) => dashboard.id !== input.dashboardId)?.id ?? null)
      : (project?.defaultDashboardId ?? null);

  const now = Date.now();
  const queries: MetaDbBatch = [
    db
      .update(dashboards)
      .set({ deletedAt: now, updatedAt: now })
      .where(
        and(
          eq(dashboards.id, input.dashboardId),
          eq(dashboards.projectId, input.projectId),
          isNull(dashboards.deletedAt),
        ),
      ),
  ];
  if (nextDefaultDashboardId !== project?.defaultDashboardId) {
    queries.unshift(
      db
        .update(projects)
        .set({ defaultDashboardId: nextDefaultDashboardId, updatedAt: now })
        .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt))),
    );
  }
  await db.batch(queries);

  return listProjectDashboards(db, input.projectId);
}

export async function setProjectDefaultDashboard(
  db: DashboardDb,
  input: { projectId: string; dashboardId: string },
): Promise<ProjectDashboardList | null> {
  const dashboard = await selectProjectDashboardRow(db, input);
  if (!dashboard) return null;
  await db
    .update(projects)
    .set({ defaultDashboardId: input.dashboardId, updatedAt: Date.now() })
    .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt)));
  return listProjectDashboards(db, input.projectId);
}

async function ensureProjectDashboardSeeds(db: DashboardDb, projectId: string): Promise<void> {
  await ensureProjectDefaultDashboard(db, projectId);
}

async function ensureProjectDefaultDashboard(db: DashboardDb, projectId: string): Promise<void> {
  const project = await selectProjectRow(db, projectId);
  if (!project) return;

  if (project.defaultDashboardId) {
    const dashboard = await selectProjectDashboardRow(db, {
      projectId,
      dashboardId: project.defaultDashboardId,
    });
    if (dashboard) return;
  }

  const firstDashboardId = await getFirstProjectDashboardId(db, projectId);
  if (firstDashboardId) {
    await db
      .update(projects)
      .set({ defaultDashboardId: firstDashboardId, updatedAt: Date.now() })
      .where(
        and(
          eq(projects.id, projectId),
          isNull(projects.deletedAt),
          project.defaultDashboardId
            ? eq(projects.defaultDashboardId, project.defaultDashboardId)
            : isNull(projects.defaultDashboardId),
        ),
      );
    return;
  }

  const seed = prepareInitialProjectDashboard({ projectId });
  const queries: MetaDbBatch = [
    db.insert(dashboards).values(seed.dashboard),
    ...buildDashboardWidgetInsertQueries(db, seed.widgets),
  ];
  queries.push(
    db
      .update(projects)
      .set({ defaultDashboardId: seed.id, updatedAt: seed.dashboard.updatedAt })
      .where(
        and(
          eq(projects.id, projectId),
          isNull(projects.deletedAt),
          project.defaultDashboardId
            ? eq(projects.defaultDashboardId, project.defaultDashboardId)
            : isNull(projects.defaultDashboardId),
        ),
      ),
    db.delete(dashboards).where(
      and(
        eq(dashboards.id, seed.id),
        notExists(
          db
            .select({ id: projects.id })
            .from(projects)
            .where(and(eq(projects.id, projectId), eq(projects.defaultDashboardId, seed.id))),
        ),
      ),
    ),
  );
  await db.batch(queries);
}

export function prepareInitialProjectDashboard(input: { projectId: string; now?: number }) {
  const now = input.now ?? Date.now();
  const id = createProjectDashboardId();
  const definition = normalizeDashboardDefinition(DEFAULT_DASHBOARD);
  return {
    id,
    dashboard: {
      id,
      projectId: input.projectId,
      name: DEFAULT_PROJECT_DASHBOARD_NAME,
      description: DEFAULT_PROJECT_DASHBOARD_DESCRIPTION,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    },
    widgets: dashboardWidgetRows({
      projectId: input.projectId,
      dashboardId: id,
      definition,
      now,
    }),
  };
}

export function buildDashboardWidgetInsertQueries(
  db: DashboardDb,
  rows: (typeof dashboardWidgets.$inferInsert)[],
): MetaDbBatchItem[] {
  return rows.map((row) => db.insert(dashboardWidgets).values(row));
}

async function insertProjectDashboard(
  db: DashboardDb,
  input: {
    id: string;
    projectId: string;
    name: string;
    description: string;
    definition: DashboardDefinition;
    setDefault: boolean;
  },
): Promise<ProjectDashboard> {
  const definition = normalizeDashboardDefinition(input.definition);
  const now = Date.now();

  const queries: MetaDbBatch = [
    db
      .insert(dashboards)
      .values({
        id: input.id,
        projectId: input.projectId,
        name: input.name,
        description: input.description,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      })
      .onConflictDoUpdate({
        target: dashboards.id,
        set: {
          projectId: input.projectId,
          name: input.name,
          description: input.description,
          updatedAt: now,
          deletedAt: null,
        },
      }),
    ...dashboardWidgetReplacementQueries(db, {
      projectId: input.projectId,
      dashboardId: input.id,
      definition,
      now,
    }),
  ];

  if (input.setDefault) {
    queries.push(
      db
        .update(projects)
        .set({ defaultDashboardId: input.id, updatedAt: now })
        .where(and(eq(projects.id, input.projectId), isNull(projects.deletedAt))),
    );
  }
  await db.batch(queries);

  const dashboard = await getProjectDashboard(db, {
    projectId: input.projectId,
    dashboardId: input.id,
  });
  if (!dashboard) throw new Error('Dashboard was not saved');
  return dashboard;
}

function dashboardWidgetReplacementQueries(
  db: DashboardDb,
  input: {
    projectId: string;
    dashboardId: string;
    definition: DashboardDefinition;
    now: number;
  },
): MetaDbBatchItem[] {
  const queries: MetaDbBatchItem[] = [
    db.delete(dashboardWidgets).where(eq(dashboardWidgets.dashboardId, input.dashboardId)),
  ];
  const rows = dashboardWidgetRows(input);
  queries.push(...buildDashboardWidgetInsertQueries(db, rows));
  return queries;
}

function dashboardWidgetRows(input: {
  projectId: string;
  dashboardId: string;
  definition: DashboardDefinition;
  now: number;
}) {
  return input.definition.widgets.map((widget, position) => ({
    id: widget.id,
    dashboardId: input.dashboardId,
    projectId: input.projectId,
    title: widget.title,
    kind: widget.kind,
    layout: widget.layout,
    config: widget.config,
    position,
    createdAt: input.now,
    updatedAt: input.now,
  }));
}

async function getDashboardDefinitionById(
  db: DashboardDb,
  dashboardId: string,
): Promise<DashboardDefinition> {
  const widgets = await db
    .select({
      id: dashboardWidgets.id,
      title: dashboardWidgets.title,
      kind: dashboardWidgets.kind,
      layout: dashboardWidgets.layout,
      config: dashboardWidgets.config,
    })
    .from(dashboardWidgets)
    .where(eq(dashboardWidgets.dashboardId, dashboardId))
    .orderBy(asc(dashboardWidgets.position));

  return normalizeDashboardDefinition({
    widgets,
  });
}

async function selectProjectDashboardRow(
  db: DashboardDb,
  input: { projectId: string; dashboardId: string },
) {
  return db
    .select({
      id: dashboards.id,
      name: dashboards.name,
      description: dashboards.description,
      createdAt: dashboards.createdAt,
      updatedAt: dashboards.updatedAt,
    })
    .from(dashboards)
    .where(
      and(
        eq(dashboards.id, input.dashboardId),
        eq(dashboards.projectId, input.projectId),
        isNull(dashboards.deletedAt),
      ),
    )
    .limit(1)
    .then((rows) => rows[0] ?? null);
}

async function selectProjectRow(db: DashboardDb, projectId: string) {
  return db
    .select({ id: projects.id, defaultDashboardId: projects.defaultDashboardId })
    .from(projects)
    .where(and(eq(projects.id, projectId), isNull(projects.deletedAt)))
    .limit(1)
    .then((rows) => rows[0] ?? null);
}

async function getProjectDefaultDashboardId(
  db: DashboardDb,
  projectId: string,
): Promise<string | null> {
  return selectProjectRow(db, projectId).then((project) => project?.defaultDashboardId ?? null);
}

async function getFirstProjectDashboardId(
  db: DashboardDb,
  projectId: string,
): Promise<string | null> {
  return db
    .select({ id: dashboards.id })
    .from(dashboards)
    .where(and(eq(dashboards.projectId, projectId), isNull(dashboards.deletedAt)))
    .orderBy(asc(dashboards.createdAt))
    .limit(1)
    .then((rows) => rows[0]?.id ?? null);
}

function normalizeDashboardName(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const name = text || fallback;
  if (name.length > 120) throw new Error('Dashboard name cannot exceed 120 characters');
  return name;
}

function normalizeDashboardDescription(value: unknown): string {
  if (typeof value !== 'string') return '';
  const description = value.trim();
  if (description.length > 500)
    throw new Error('Dashboard description cannot exceed 500 characters');
  return description;
}
