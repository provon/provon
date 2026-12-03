import { Hono, type Context } from 'hono';
import type { RequestContext } from '@provon/auth/request-context';
import type { ApiKeyCapability } from '@provon/auth/credentials/api-key-capabilities';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { Permission } from '@provon/auth/access/permissions';
import type {
  DashboardWidgetQueryExecution,
  DashboardQueryWidgetDefinition,
  DashboardQueryService,
} from '@provon/observability/dashboards/query-service';
import { maxDashboardWidgets } from '@provon/observability/dashboards/constants';
import { normalizeDashboardDefinition } from '@provon/observability/dashboards/normalizer';
import { resolveTimeRange } from '@provon/observability/time-range';
import {
  type CreateProjectDashboardRequest,
  isQueryWidget,
  type UpdateProjectDashboardRequest,
} from '@provon/observability/dashboards/definition';
import {
  isResponse,
  requireApiKeyCapability,
  requireProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { readJsonObject } from '../http/request/payload.js';
import type { ProjectDashboardStore } from '@provon/observability/dashboards/store';

export interface DashboardRoutesOptions {
  authResolver?: AuthResolver;
  store: ProjectDashboardStore;
  queryService: DashboardQueryService;
}

/** Reported in the init event when a query service cannot declare its own capacity. */
const DEFAULT_DASHBOARD_WIDGET_CONCURRENCY = 3;

export function createDashboardRoutes(opts: DashboardRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();

  app.get('/v1/projects/:projectId/dashboards', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:read',
      'project:read',
    );
    if (isResponse(requestContext)) return requestContext;
    return c.json(await opts.store.listProjectDashboards(requestContext.projectId));
  });

  app.get('/v1/projects/:projectId/dashboard-overview', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:read',
      'project:read',
    );
    if (isResponse(requestContext)) return requestContext;

    const projectId = requestContext.projectId;
    const requestedDashboardId = c.req.query('dashboardId')?.trim() || null;
    return c.json(
      await opts.store.getProjectDashboardOverview(projectId, requestedDashboardId ?? undefined),
    );
  });

  app.post('/v1/projects/:projectId/dashboards', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:write',
      'project:update',
    );
    if (isResponse(requestContext)) return requestContext;
    const payload = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (payload instanceof Response) return payload;

    try {
      const dashboard = await opts.store.createProjectDashboard(
        requestContext.projectId,
        payload as CreateProjectDashboardRequest,
      );
      return c.json(dashboard, 201);
    } catch (err) {
      return invalidDashboardResponse(err, 'Dashboard could not be created');
    }
  });

  app.put('/v1/projects/:projectId/default-dashboard', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:write',
      'project:update',
    );
    if (isResponse(requestContext)) return requestContext;
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const dashboardId = typeof payload.dashboardId === 'string' ? payload.dashboardId.trim() : '';
    if (!dashboardId) {
      return jsonErrorResponse(
        400,
        'INVALID_DASHBOARD_ID',
        'dashboardId must be a non-empty string',
      );
    }
    const list = await opts.store.setProjectDefaultDashboard(requestContext.projectId, dashboardId);
    if (!list) return dashboardNotFound();
    return c.json(list);
  });

  app.get('/v1/projects/:projectId/dashboards/:dashboardId', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:read',
      'project:read',
    );
    if (isResponse(requestContext)) return requestContext;
    const dashboard = await opts.store.getProjectDashboard(
      requestContext.projectId,
      c.req.param('dashboardId'),
    );
    if (!dashboard) return dashboardNotFound();
    return c.json(dashboard);
  });

  app.patch('/v1/projects/:projectId/dashboards/:dashboardId', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:write',
      'project:update',
    );
    if (isResponse(requestContext)) return requestContext;
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;

    try {
      const dashboard = await opts.store.updateProjectDashboard(
        requestContext.projectId,
        c.req.param('dashboardId'),
        payload as UpdateProjectDashboardRequest,
      );
      if (!dashboard) return dashboardNotFound();
      return c.json(dashboard);
    } catch (err) {
      return invalidDashboardResponse(err, 'Dashboard could not be updated');
    }
  });

  app.delete('/v1/projects/:projectId/dashboards/:dashboardId', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'workspace:write',
      'project:update',
    );
    if (isResponse(requestContext)) return requestContext;

    try {
      const list = await opts.store.deleteProjectDashboard(
        requestContext.projectId,
        c.req.param('dashboardId'),
      );
      if (!list) return dashboardNotFound();
      return c.json(list);
    } catch (err) {
      return invalidDashboardResponse(err, 'Dashboard could not be deleted');
    }
  });

  app.post('/v1/projects/:projectId/dashboard-queries', async (c) => {
    const requestContext = await resolveDashboardAccess(
      c,
      authResolver,
      'telemetry:read',
      'project:data:read',
    );
    if (isResponse(requestContext)) return requestContext;
    return streamDashboard(c, requestContext, opts.queryService);
  });

  return app;
}

async function resolveDashboardAccess(
  c: Context,
  authResolver: AuthResolver,
  apiKeyCapability: ApiKeyCapability,
  userPermission: Permission,
): Promise<RequestContext | Response> {
  const requestContext = await resolveRequestContext(
    authResolver,
    c.req.raw,
    c.req.param('projectId'),
  );
  if (isResponse(requestContext)) return requestContext;
  if (requestContext.actor.type === 'api_key') {
    return requireApiKeyCapability(requestContext, apiKeyCapability) ?? requestContext;
  }
  return requireProjectPermission(requestContext, userPermission) ?? requestContext;
}

async function streamDashboard(
  c: Context,
  requestContext: RequestContext,
  queryService: DashboardQueryService,
): Promise<Response> {
  let payload: Record<string, unknown> = {};
  try {
    const body = await c.req.raw.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonErrorResponse(400, 'INVALID_JSON', 'Request body must be a JSON object');
    }
    payload = body as Record<string, unknown>;
  } catch {
    return jsonErrorResponse(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }

  const { startMs: queryStartMs, endMs } = resolveTimeRange(
    typeof payload.range === 'string' ? payload.range : null,
  );

  if (!Array.isArray(payload.widgets)) {
    return jsonErrorResponse(
      400,
      'INVALID_DASHBOARD_DEFINITION',
      'Dashboard widgets must be provided',
    );
  }

  if (payload.widgets.length > maxDashboardWidgets) {
    return jsonErrorResponse(
      400,
      'DASHBOARD_WIDGET_LIMIT_EXCEEDED',
      `Dashboard stream supports at most ${maxDashboardWidgets} widgets per request`,
    );
  }

  let widgets: DashboardQueryWidgetDefinition[] = [];
  try {
    widgets = normalizeDashboardDefinition({ widgets: payload.widgets })
      .widgets.filter(isQueryWidget)
      .map((widget) => ({ id: widget.id, title: widget.title, query: widget.config.query }));
  } catch (err) {
    return jsonErrorResponse(
      400,
      'INVALID_DASHBOARD_DEFINITION',
      err instanceof Error ? err.message : 'Dashboard widgets are invalid',
    );
  }
  const encoder = new TextEncoder();
  let queryAbortController: AbortController | null = null;
  const request = c.req.raw;

  const stream = new ReadableStream({
    async start(controller) {
      let streamClosed = false;
      let completedWidgets = 0;
      const currentQueryAbortController = new AbortController();
      queryAbortController = currentQueryAbortController;

      const abortQueryExecution = (reason?: unknown) => {
        if (currentQueryAbortController.signal.aborted) return;
        currentQueryAbortController.abort(reason);
      };
      const onRequestAbort = () => abortQueryExecution(request.signal.reason);
      if (request.signal.aborted) abortQueryExecution(request.signal.reason);
      else request.signal.addEventListener('abort', onRequestAbort, { once: true });

      const closeStream = () => {
        if (streamClosed) return;
        streamClosed = true;
        request.signal.removeEventListener('abort', onRequestAbort);
        try {
          controller.close();
        } catch {
          // The client may have already canceled the stream.
        }
      };
      const sendEvent = (event: string, data: unknown): boolean => {
        if (streamClosed || request.signal.aborted || currentQueryAbortController.signal.aborted) {
          return false;
        }
        const json = JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? Number(v) : v));
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${json}\n\n`));
          return true;
        } catch {
          streamClosed = true;
          return false;
        }
      };
      const sendWidgetResult = (result: DashboardWidgetQueryExecution) => {
        completedWidgets += 1;
        const progressSent = sendEvent('progress', {
          completedWidgets,
          totalWidgets: widgets.length,
          index: result.index,
          widgetId: result.widget.id,
          percent: Math.floor((completedWidgets / widgets.length) * 100),
          durationMs: result.durationMs,
        });
        if (!progressSent) {
          abortQueryExecution(new Error('Dashboard stream closed'));
          return;
        }

        const sent =
          result.status === 'success'
            ? sendEvent('widget_data', {
                widgetId: result.widget.id,
                status: 'success',
                rows: result.result.rows,
                trend: result.result.trend ?? null,
                durationMs: result.durationMs,
              })
            : sendEvent('widget_data', {
                widgetId: result.widget.id,
                status: 'error',
                error: errorMessageOf(result.error),
                rows: [],
                durationMs: result.durationMs,
              });
        if (!sent) abortQueryExecution(new Error('Dashboard stream closed'));
      };

      try {
        if (
          !sendEvent('init', {
            totalWidgets: widgets.length,
            maxConcurrency:
              queryService.maxConcurrentWidgets ?? DEFAULT_DASHBOARD_WIDGET_CONCURRENCY,
          })
        ) {
          closeStream();
          return;
        }

        const streamStartedAt = Date.now();
        const result =
          widgets.length > 0
            ? await queryService.executeWidgetsWithPriorRange(
                requestContext.projectId,
                widgets,
                queryStartMs,
                endMs,
                {
                  signal: currentQueryAbortController.signal,
                  onWidgetResult: sendWidgetResult,
                },
              )
            : { aborted: false, durationMs: Date.now() - streamStartedAt, widgets: [] };

        if (
          !request.signal.aborted &&
          !result.aborted &&
          !currentQueryAbortController.signal.aborted
        ) {
          sendEvent('progress', {
            completedWidgets,
            totalWidgets: widgets.length,
            percent: 100,
            durationMs: Date.now() - streamStartedAt,
          });
          sendEvent('complete', {
            success: true,
            durationMs: Date.now() - streamStartedAt,
            completedWidgets,
          });
        }
        closeStream();
      } catch (e) {
        const errorMessage = e instanceof Error ? e.message : 'Stream processing error';
        if (!request.signal.aborted && !currentQueryAbortController.signal.aborted) {
          sendEvent('error', { message: errorMessage });
        }
        closeStream();
      } finally {
        if (queryAbortController === currentQueryAbortController) queryAbortController = null;
      }
    },
    cancel(reason) {
      queryAbortController?.abort(reason);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}

function dashboardNotFound(): Response {
  return jsonErrorResponse(404, 'DASHBOARD_NOT_FOUND', 'Dashboard not found');
}

function invalidDashboardResponse(err: unknown, fallback: string): Response {
  return jsonErrorResponse(400, 'INVALID_DASHBOARD', err instanceof Error ? err.message : fallback);
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
