import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import { resolveTimeRange } from '@provon/observability/time-range';
import {
  isResponse,
  requireApiKeyCapability,
  requirePublicApiKey,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import type { ListLogResult, LogListCursor, LogStore } from '@provon/observability/log-store';
import type {
  ListMetricResult,
  MetricListCursor,
  MetricStore,
} from '@provon/observability/metric-store';

export interface TelemetryRoutesOptions {
  logStore: LogStore;
  metricStore: MetricStore;
  authResolver?: AuthResolver;
}

export function createTelemetryRoutes(opts: TelemetryRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();

  app.get('/v1/logs', async (c) => {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
    const capabilityError = requireApiKeyCapability(requestContext, 'telemetry:read');
    if (capabilityError) return capabilityError;
    const query = c.req.query();
    const limit = clampInt(query['limit'], 100, 1, 500);
    const cursor = parseLogCursor(c, query['cursor']);
    if (isResponse(cursor)) return cursor;
    const timeRange = parseRequiredTelemetryTimeRange(c, query, 'logs');
    if (isResponse(timeRange)) return timeRange;
    const logs = await opts.logStore.listLogs(requestContext.projectId, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...timeRange,
      ...(query['traceId'] ? { traceId: query['traceId'] } : {}),
      ...(query['eventName'] ? { eventName: query['eventName'] } : {}),
    });
    return c.json(logListResponse(logs));
  });

  app.get('/v1/projects/:projectId/logs', async (c) => {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'telemetry:read');
    if (capabilityError) return capabilityError;
    const query = c.req.query();
    const limit = clampInt(query['limit'], 100, 1, 500);
    const cursor = parseLogCursor(c, query['cursor']);
    if (isResponse(cursor)) return cursor;
    const timeRange = parseRequiredTelemetryTimeRange(c, query, 'logs');
    if (isResponse(timeRange)) return timeRange;
    const logs = await opts.logStore.listLogs(requestContext.projectId, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...timeRange,
      ...(query['traceId'] ? { traceId: query['traceId'] } : {}),
      ...(query['eventName'] ? { eventName: query['eventName'] } : {}),
    });
    return c.json(logListResponse(logs));
  });

  app.get('/v1/metrics', async (c) => {
    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;
    const publicApiKeyError = requirePublicApiKey(requestContext);
    if (publicApiKeyError) return publicApiKeyError;
    const capabilityError = requireApiKeyCapability(requestContext, 'telemetry:read');
    if (capabilityError) return capabilityError;
    const query = c.req.query();
    const limit = clampInt(query['limit'], 100, 1, 500);
    const cursor = parseMetricCursor(c, query['cursor']);
    if (isResponse(cursor)) return cursor;
    const timeRange = parseRequiredTelemetryTimeRange(c, query, 'metrics');
    if (isResponse(timeRange)) return timeRange;
    const metricNames = query['metricNames']
      ?.split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const metrics = await opts.metricStore.listMetrics(requestContext.projectId, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...timeRange,
      ...(metricNames && metricNames.length > 0 ? { metricNames } : {}),
    });
    return c.json(metricListResponse(metrics));
  });

  app.get('/v1/projects/:projectId/metrics', async (c) => {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    const capabilityError = requireApiKeyCapability(requestContext, 'telemetry:read');
    if (capabilityError) return capabilityError;
    const query = c.req.query();
    const limit = clampInt(query['limit'], 100, 1, 500);
    const cursor = parseMetricCursor(c, query['cursor']);
    if (isResponse(cursor)) return cursor;
    const timeRange = parseRequiredTelemetryTimeRange(c, query, 'metrics');
    if (isResponse(timeRange)) return timeRange;
    const metricNames = query['metricNames']
      ?.split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const metrics = await opts.metricStore.listMetrics(requestContext.projectId, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...timeRange,
      ...(metricNames && metricNames.length > 0 ? { metricNames } : {}),
    });
    return c.json(metricListResponse(metrics));
  });

  return app;
}

function clampInt(raw: string | undefined, fallback: number, lo: number, hi: number): number {
  const n = raw === undefined ? fallback : Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, Math.floor(n)));
}

function optionalInt(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.floor(n);
}

function parseRequiredTelemetryTimeRange(
  c: Context,
  query: Record<string, string>,
  label: 'logs' | 'metrics',
): { startMs: number; endMs: number } | Response {
  const explicitRange = query['range']?.trim();
  if (explicitRange) {
    const range = resolveTimeRange(explicitRange);
    return { startMs: range.startMs, endMs: range.endMs };
  }

  const startMs = optionalInt(query['startMs']);
  const endMs = optionalInt(query['endMs']);
  if (startMs !== null && endMs !== null && startMs <= endMs) {
    return { startMs, endMs };
  }

  return c.json(
    {
      error: `range or startMs/endMs is required when listing ${label}`,
    },
    400,
  );
}

function logListResponse(result: ListLogResult): {
  logs: ListLogResult['logs'];
  pagination: { limit: number; nextCursor: string | null };
} {
  return {
    logs: result.logs,
    pagination: {
      limit: result.pagination.limit,
      nextCursor: result.pagination.nextCursor
        ? encodeLogCursor(result.pagination.nextCursor)
        : null,
    },
  };
}

function metricListResponse(result: ListMetricResult): {
  metrics: ListMetricResult['metrics'];
  pagination: { limit: number; nextCursor: string | null };
} {
  return {
    metrics: result.metrics,
    pagination: {
      limit: result.pagination.limit,
      nextCursor: result.pagination.nextCursor
        ? encodeMetricCursor(result.pagination.nextCursor)
        : null,
    },
  };
}

function parseLogCursor(c: Context, raw: string | undefined): LogListCursor | Response | null {
  const parts = parseCursorParts(c, raw, 'log cursor', 2);
  if (!parts || isResponse(parts)) return parts;
  const timeMs = Number(parts[0]);
  const id = decodePathPart(parts[1] ?? '');
  if (!Number.isFinite(timeMs) || id.length === 0) return invalidCursor(c, 'log cursor');
  return { timeMs: Math.floor(timeMs), id };
}

function parseMetricCursor(
  c: Context,
  raw: string | undefined,
): MetricListCursor | Response | null {
  const parts = parseCursorParts(c, raw, 'metric cursor', 3);
  if (!parts || isResponse(parts)) return parts;
  const timeMs = Number(parts[0]);
  const metricName = decodePathPart(parts[1] ?? '');
  const id = decodePathPart(parts[2] ?? '');
  if (!Number.isFinite(timeMs) || metricName.length === 0 || id.length === 0) {
    return invalidCursor(c, 'metric cursor');
  }
  return { timeMs: Math.floor(timeMs), metricName, id };
}

function parseCursorParts(
  c: Context,
  raw: string | undefined,
  label: string,
  expectedParts: number,
): string[] | Response | null {
  const value = raw?.trim();
  if (!value) return null;
  const parts = value.split('\t');
  return parts.length === expectedParts ? parts : invalidCursor(c, label);
}

function encodeLogCursor(cursor: LogListCursor): string {
  return `${Math.floor(cursor.timeMs)}\t${encodeURIComponent(cursor.id)}`;
}

function encodeMetricCursor(cursor: MetricListCursor): string {
  return `${Math.floor(cursor.timeMs)}\t${encodeURIComponent(cursor.metricName)}\t${encodeURIComponent(cursor.id)}`;
}

function invalidCursor(c: Context, label: string): Response {
  return c.json({ error: `invalid ${label}` }, 400);
}

function decodePathPart(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
