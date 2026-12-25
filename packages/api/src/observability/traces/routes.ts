import { isGuardrailPluginId } from '@provon/observability/guardrails/hits';
import { GUARDRAIL_PLUGIN_IDS } from '@provon/guardrails/catalog';
import type { GuardrailQueryService } from '@provon/observability/guardrails/query-service';
import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { decodeFilterState } from '@provon/observability/list-filter';
import type { BlobStore } from '@provon/observability/blob-store';
import {
  AnchorTraceNotFoundError,
  InvalidTrajectoryCursorError,
  listConversationTrajectory,
  listConversationTraces,
} from '@provon/observability/conversation/trace-service';
import { getConversationSpanForest } from '@provon/observability/conversation/span-forest';
import {
  ConversationDetailNotFoundError,
  getConversationDetailSubject,
  getTraceDetailSubject,
  TraceSubjectAnchorNotFoundError,
  type TraceDetailSubject,
} from '@provon/observability/conversation/detail-subject';
import { getTrajectoryContent } from '@provon/observability/conversation/trajectory-content';
import {
  MAX_TRAJECTORY_CONTENT_REFS,
  type TrajectoryStepContentRef,
} from '@provon/observability/conversation/trajectory-outline';
import {
  isResponse,
  requireApiKeyCapability,
  requirePublicApiKey,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import type {
  TelemetrySummaryQueryService,
  TraceLevelFilter,
  TraceRangeBounds,
  TraceSummary,
  TraceSearchType,
} from '@provon/observability/trace-summary/query-service';
import type {
  TraceOverview,
  TraceOverviewSummary,
  TraceStore,
  TraceSpanSummary,
} from '@provon/observability/trace/store';
import {
  conversationCursorForRow,
  encodeConversationTraceCursor,
  encodeConversationTrajectoryCursor,
  encodeListCursor,
  observedUserCursorForRow,
  pageResponse,
  parseConversationListCursor,
  parseConversationTraceCursor,
  parseConversationTrajectoryCursor,
  parseObservedUserListCursor,
  parseTraceListCursor,
  parseTraceSpanCursor,
  traceCursorForRow,
} from './pagination.js';
import {
  clampInt,
  missingRouteParam,
  normalizeLimitOption,
  parseOptionalEpochMs,
  parseTraceLevels,
  parseTraceRange,
  parseTraceSearchTypes,
  routeParam,
  traceStatsBucketMs,
} from './inputs.js';
import {
  findTraceAttachmentReference,
  isProjectTraceAttachmentBlobKey,
  jsonWithResponseSizeLimit,
  safeAttachmentContentType,
} from './attachments.js';
import { readBlobResponseBody } from '../blob-response.js';
import { notFoundResponse } from '../../http/hono/responses.js';
import { TraceDetailSubjectCache } from './detail-subject-cache.js';

export interface TraceRoutesOptions {
  traceStore: TraceStore;
  summaryQueryService: TelemetrySummaryQueryService & GuardrailQueryService;
  blobStore?: BlobStore;
  authResolver?: AuthResolver;
  traceOverviewDefaultSpanLimit?: number;
  traceOverviewMaxSpanLimit?: number;
  traceOverviewMaxResponseBytes?: number;
  /** Short-TTL per-isolate cache for the fused detail subject; 0 disables it. */
  traceDetailSubjectCacheTtlMs?: number;
}

export type { TraceOverview, TraceOverviewSummary, TraceSpanSummary };
export type { TraceLevelFilter, TraceRangeBounds, TraceSearchType, TraceSummary };

const DEFAULT_TRACE_OVERVIEW_SPAN_LIMIT = 100;
const DEFAULT_TRACE_OVERVIEW_MAX_SPAN_LIMIT = 500;
const DEFAULT_TRACE_OVERVIEW_MAX_RESPONSE_BYTES = 1_000_000;
const DEFAULT_TRACE_DETAIL_SUBJECT_CACHE_TTL_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;

interface TraceRouteScope {
  readonly requestedProjectId?: (c: Context) => string | undefined;
  readonly apiKeyOnly?: boolean;
}

export function createTraceRoutes(opts: TraceRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const traceOverviewDefaultSpanLimit = normalizeLimitOption(
    opts.traceOverviewDefaultSpanLimit,
    DEFAULT_TRACE_OVERVIEW_SPAN_LIMIT,
  );
  const traceOverviewMaxSpanLimit = normalizeLimitOption(
    opts.traceOverviewMaxSpanLimit,
    DEFAULT_TRACE_OVERVIEW_MAX_SPAN_LIMIT,
  );
  const traceOverviewMaxResponseBytes = normalizeLimitOption(
    opts.traceOverviewMaxResponseBytes,
    DEFAULT_TRACE_OVERVIEW_MAX_RESPONSE_BYTES,
  );
  const detailSubjectCache = new TraceDetailSubjectCache({
    ttlMs: normalizeLimitOption(
      opts.traceDetailSubjectCacheTtlMs,
      DEFAULT_TRACE_DETAIL_SUBJECT_CACHE_TTL_MS,
    ),
  });

  const projectRouteScope: TraceRouteScope = {
    requestedProjectId: (c) => c.req.param('projectId'),
  };
  const publicApiScope: TraceRouteScope = {
    apiKeyOnly: true,
  };

  app.get('/v1/projects/:projectId/traces', listTraces(projectRouteScope));
  app.get('/v1/traces', listTraces(publicApiScope));
  app.get('/v1/projects/:projectId/traces/guardrail-stats', getGuardrailStats(projectRouteScope));
  app.get('/v1/traces/guardrail-stats', getGuardrailStats(publicApiScope));
  app.get('/v1/projects/:projectId/traces/stats', getTraceStats(projectRouteScope));
  app.get('/v1/traces/stats', getTraceStats(publicApiScope));
  app.get('/v1/projects/:projectId/traces/:traceId', getTraceOverview(projectRouteScope));
  app.get('/v1/traces/:traceId', getTraceOverview(publicApiScope));
  app.get(
    '/v1/projects/:projectId/traces/:traceId/detail',
    getTraceDetailSubjectRoute(projectRouteScope),
  );
  app.get('/v1/traces/:traceId/detail', getTraceDetailSubjectRoute(publicApiScope));
  app.get('/v1/projects/:projectId/traces/:traceId/spans', listTraceSpans(projectRouteScope));
  app.get('/v1/traces/:traceId/spans', listTraceSpans(publicApiScope));
  app.get('/v1/projects/:projectId/traces/:traceId/spans/:spanId', getSpan(projectRouteScope));
  app.get('/v1/traces/:traceId/spans/:spanId', getSpan(publicApiScope));
  app.get(
    '/v1/projects/:projectId/traces/:traceId/spans/:spanId/attachments/:contentHash',
    getTraceAttachment(projectRouteScope),
  );
  app.get(
    '/v1/traces/:traceId/spans/:spanId/attachments/:contentHash',
    getTraceAttachment(publicApiScope),
  );

  app.get('/v1/projects/:projectId/conversations', listConversations(projectRouteScope));
  app.get('/v1/conversations', listConversations(publicApiScope));
  app.get(
    '/v1/projects/:projectId/conversations/:conversationId/traces',
    listConversationTracesRoute(projectRouteScope),
  );
  app.get('/v1/conversations/:conversationId/traces', listConversationTracesRoute(publicApiScope));
  app.get(
    '/v1/projects/:projectId/conversations/:conversationId/trajectory',
    listConversationTrajectoryRoute(projectRouteScope),
  );
  app.get(
    '/v1/conversations/:conversationId/trajectory',
    listConversationTrajectoryRoute(publicApiScope),
  );
  app.get(
    '/v1/projects/:projectId/conversations/:conversationId/detail',
    getConversationDetailSubjectRoute(projectRouteScope),
  );
  app.get(
    '/v1/conversations/:conversationId/detail',
    getConversationDetailSubjectRoute(publicApiScope),
  );
  app.post('/v1/projects/:projectId/trajectory/content', postTrajectoryContent(projectRouteScope));
  app.post('/v1/trajectory/content', postTrajectoryContent(publicApiScope));
  app.get(
    '/v1/projects/:projectId/conversations/:conversationId/spans',
    conversationSpanForestRoute(projectRouteScope),
  );
  app.get('/v1/conversations/:conversationId/spans', conversationSpanForestRoute(publicApiScope));
  app.get('/v1/projects/:projectId/observed-users', listUsers(projectRouteScope));
  app.get('/v1/observed-users', listUsers(publicApiScope));
  app.get('/v1/projects/:projectId/observed-users/:userId', getUser(projectRouteScope));
  app.get('/v1/observed-users/:userId', getUser(publicApiScope));

  function listTraces(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const limit = clampInt(query['limit'], 100, 1, 500);
      const cursor = parseTraceListCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const searchType = parseTraceSearchTypes(query['searchType']);
      const range = parseTraceRange(query);
      const level = parseTraceLevels(query['level']);
      const traces = await opts.summaryQueryService.listTraces(requestContext.projectId, {
        limit: limit + 1,
        ...(cursor ? { cursor } : {}),
        query: query['query']?.trim() || undefined,
        searchType,
        range,
        level,
        issue:
          query['issue'] === 'errors' || query['issue'] === 'guardrails'
            ? query['issue']
            : undefined,
        filters: decodeFilterState(query['filter']),
      });
      return c.json(pageResponse('traces', traces, limit, traceCursorForRow));
    };
  }

  function getGuardrailStats(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const requestedPluginIds = (c.req.query('pluginId') ?? '').split(',').filter(Boolean);
      // Omitting `pluginId` aggregates every catalog rule, so a client that only
      // wants an overview does not have to enumerate rule ids first.
      const pluginIds =
        requestedPluginIds.length > 0 ? requestedPluginIds : Object.values(GUARDRAIL_PLUGIN_IDS);
      if (pluginIds.length > 100 || pluginIds.some((id) => !isGuardrailPluginId(id))) {
        return c.json(
          { error: 'pluginId must contain at most 100 valid guardrail plugin ids' },
          400,
        );
      }
      return c.json(
        await opts.summaryQueryService.getGuardrailStats(requestContext.projectId, {
          range: parseTraceRange(c.req.query()),
          pluginIds: [...new Set(pluginIds)],
        }),
      );
    };
  }

  function getTraceStats(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const range = parseTraceRange(query);
      const stats = await opts.summaryQueryService.getTraceStats(requestContext.projectId, {
        query: query['query']?.trim() || undefined,
        searchType: parseTraceSearchTypes(query['searchType']),
        range,
        level: parseTraceLevels(query['level']),
        issue:
          query['issue'] === 'errors' || query['issue'] === 'guardrails'
            ? query['issue']
            : undefined,
        filters: decodeFilterState(query['filter']),
        bucketMs: traceStatsBucketMs(range),
      });
      return c.json(stats);
    };
  }

  function listConversations(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const limit = clampInt(query['limit'], 100, 1, 500);
      const cursor = parseConversationListCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const range = parseTraceRange(query);
      const conversations = await opts.summaryQueryService.listConversations(
        requestContext.projectId,
        {
          limit: limit + 1,
          ...(cursor ? { cursor } : {}),
          range,
          filters: decodeFilterState(query['filter']),
          ...(query['search'] ? { search: query['search'] } : {}),
          searchType: parseTraceSearchTypes(query['searchType']),
          issue:
            query['issue'] === 'errors' || query['issue'] === 'guardrails'
              ? query['issue']
              : undefined,
          ...(query['userId']?.trim() ? { userId: query['userId'].trim() } : {}),
        },
      );
      return c.json(pageResponse('conversations', conversations, limit, conversationCursorForRow));
    };
  }

  function listUsers(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const limit = clampInt(query['limit'], 100, 1, 500);
      const cursor = parseObservedUserListCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const range = parseTraceRange(query);
      const users = await opts.summaryQueryService.listUsers(requestContext.projectId, {
        limit: limit + 1,
        ...(cursor ? { cursor } : {}),
        range,
        filters: decodeFilterState(query['filter']),
        ...(query['search'] ? { search: query['search'] } : {}),
      });
      return c.json(pageResponse('users', users, limit, observedUserCursorForRow));
    };
  }

  function getUser(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const userId = routeParam(c, 'userId');
      if (!userId) return missingRouteParam(c, 'userId');
      const [user] = await opts.summaryQueryService.listUsers(requestContext.projectId, {
        limit: 1,
        userId,
      });
      if (!user) return c.json({ error: 'user not found' }, 404);
      return c.json(user);
    };
  }

  function listConversationTracesRoute(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const cursor = parseConversationTraceCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const anchorTraceId = query['anchorTraceId']?.trim() || undefined;
      if (cursor && anchorTraceId) {
        return c.json({ error: 'cursor and anchorTraceId are mutually exclusive' }, 400);
      }
      const limit = clampInt(query['limit'], 50, 1, 50);
      const conversationId = routeParam(c, 'conversationId');
      if (!conversationId) return missingRouteParam(c, 'conversationId');
      let result;
      try {
        result = await listConversationTraces(
          {
            summaryQueryService: opts.summaryQueryService,
            tracePayloadReader: opts.traceStore,
          },
          requestContext.projectId,
          conversationId,
          {
            limit,
            ...(cursor ? { cursor } : {}),
            ...(anchorTraceId ? { anchorTraceId } : {}),
            signal: c.req.raw.signal,
          },
        );
      } catch (err) {
        if (err instanceof AnchorTraceNotFoundError) {
          return c.json({ error: 'anchor trace not found in conversation' }, 409);
        }
        throw err;
      }
      return c.json({
        traces: result.traces,
        pagination: {
          limit: result.pagination.limit,
          nextCursor: result.pagination.nextCursor
            ? encodeConversationTraceCursor(result.pagination.nextCursor)
            : null,
          prevCursor: result.pagination.prevCursor
            ? encodeConversationTraceCursor(result.pagination.prevCursor)
            : null,
          anchorIndex: result.pagination.anchorIndex ?? null,
          totalTraceCount: result.pagination.totalTraceCount ?? null,
        },
      });
    };
  }

  function listConversationTrajectoryRoute(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const cursor = parseConversationTrajectoryCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const anchorTraceId = query['anchorTraceId']?.trim() || undefined;
      const anchorSpanId = query['anchorSpanId']?.trim() || undefined;
      if (cursor && anchorTraceId) {
        return c.json({ error: 'cursor and anchorTraceId are mutually exclusive' }, 400);
      }
      const limit = clampInt(query['limit'], 50, 1, 50);
      const conversationId = routeParam(c, 'conversationId');
      if (!conversationId) return missingRouteParam(c, 'conversationId');
      let result;
      try {
        result = await listConversationTrajectory(
          {
            summaryQueryService: opts.summaryQueryService,
            tracePayloadReader: opts.traceStore,
          },
          requestContext.projectId,
          conversationId,
          {
            limit,
            ...(cursor ? { cursor } : {}),
            ...(anchorTraceId ? { anchorTraceId } : {}),
            ...(anchorSpanId ? { anchorSpanId } : {}),
            signal: c.req.raw.signal,
          },
        );
      } catch (err) {
        if (err instanceof AnchorTraceNotFoundError) {
          return c.json({ error: 'anchor trace not found in conversation' }, 409);
        }
        if (err instanceof InvalidTrajectoryCursorError) {
          return c.json({ error: 'trajectory cursor not found in conversation' }, 409);
        }
        throw err;
      }
      return jsonWithResponseSizeLimit(
        {
          turns: result.turns,
          traceGroups: result.traceGroups,
          spanSummaries: result.spanSummaries,
          totalSpanCount: result.totalSpanCount,
          spansTruncated: result.spansTruncated,
          pagination: {
            limit: result.pagination.limit,
            nextCursor: result.pagination.nextCursor
              ? encodeConversationTrajectoryCursor(result.pagination.nextCursor)
              : null,
            prevCursor: result.pagination.prevCursor
              ? encodeConversationTrajectoryCursor(result.pagination.prevCursor)
              : null,
          },
        },
        traceOverviewMaxResponseBytes,
      );
    };
  }

  /**
   * Batch-resolve deferred trajectory content (full step messages and tool
   * payloads) addressed by content refs. The detail subject and trajectory
   * pages only carry bounded outlines; this is the on-demand content tier.
   */
  function postTrajectoryContent(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;

      const body = await c.req.json().catch(() => null);
      const refs = parseTrajectoryStepContentRefs(body);
      if (refs instanceof Response) return refs;

      const contents = await getTrajectoryContent(opts.traceStore, requestContext.projectId, refs, {
        signal: c.req.raw.signal,
      });
      return c.json({ contents });
    };
  }

  /**
   * Span forest of a whole conversation, for the Tree pane of the fused
   * trace/conversation detail page. Unlike `/traces/:traceId`, this returns
   * the spans of every trace in the conversation plus the per-trace grouping the
   * Tree pane needs to render one root per turn.
   */
  function conversationSpanForestRoute(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const conversationId = routeParam(c, 'conversationId');
      if (!conversationId) return missingRouteParam(c, 'conversationId');
      const query = c.req.query();
      const cursor = parseTraceListCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const forest = await getConversationSpanForest(
        {
          summaryQueryService: opts.summaryQueryService,
          tracePayloadReader: opts.traceStore,
        },
        requestContext.projectId,
        conversationId,
        {
          traceLimit: clampInt(query['traceLimit'], 50, 1, 200),
          ...(cursor ? { cursor } : {}),
          signal: c.req.raw.signal,
        },
      );
      const oldestTrace = forest.traceGroups[0];
      return jsonWithResponseSizeLimit(
        {
          ...forest,
          nextCursor:
            forest.hasMoreTraces && oldestTrace
              ? encodeListCursor(oldestTrace.startedAt, oldestTrace.traceId)
              : null,
        },
        traceOverviewMaxResponseBytes,
      );
    };
  }

  function listTraceSpans(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const limit = clampInt(query['limit'], 100, 1, 500);
      const cursor = parseTraceSpanCursor(c, query['cursor']);
      if (isResponse(cursor)) return cursor;
      const traceId = routeParam(c, 'traceId');
      if (!traceId) return missingRouteParam(c, 'traceId');
      const result = await opts.traceStore.listTraceSpansPage(requestContext.projectId, traceId, {
        limit,
        ...(cursor ? { cursor } : {}),
        signal: c.req.raw.signal,
      });
      return c.json({
        spans: result.spans,
        pagination: {
          limit: result.pagination.limit,
          nextCursor: result.pagination.nextCursor
            ? encodeListCursor(
                result.pagination.nextCursor.startMs,
                result.pagination.nextCursor.spanId,
              )
            : null,
        },
      });
    };
  }

  function getTraceOverview(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const query = c.req.query();
      const spanLimit = clampInt(
        query['limit'],
        traceOverviewDefaultSpanLimit,
        1,
        traceOverviewMaxSpanLimit,
      );
      const spanCursor = query['cursor']?.trim() || null;
      const traceId = routeParam(c, 'traceId');
      if (!traceId) return missingRouteParam(c, 'traceId');
      const overview = await opts.traceStore.getTraceOverview(requestContext.projectId, traceId, {
        spanLimit,
        spanCursor,
        signal: c.req.raw.signal,
      });
      if (!overview) return notFoundResponse('Trace not found', 'TRACE_NOT_FOUND');
      return jsonWithResponseSizeLimit(overview, traceOverviewMaxResponseBytes);
    };
  }

  function getTraceDetailSubjectRoute(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const traceId = routeParam(c, 'traceId');
      if (!traceId) return missingRouteParam(c, 'traceId');
      const query = c.req.query();
      const anchorSpanId = query['anchorSpanId']?.trim() || undefined;
      const anchorStartedAt = parseOptionalEpochMs(query['anchorStartedAt']);
      const anchorConversationId = query['anchorConversationId']?.trim() || undefined;
      const trajectoryLimit = clampInt(query['trajectoryLimit'], 50, 1, 50);
      const cacheKey = [
        requestContext.projectId,
        traceId,
        anchorSpanId ?? '',
        trajectoryLimit,
      ].join('\u0000');
      try {
        const subject = await detailSubjectCache.getOrLoad(cacheKey, () =>
          getTraceDetailSubject(
            {
              summaryQueryService: opts.summaryQueryService,
              tracePayloadReader: opts.traceStore,
            },
            requestContext.projectId,
            traceId,
            {
              anchorSpanId,
              trajectoryLimit,
              ...(anchorStartedAt !== undefined ? { anchorStartedAt } : {}),
              ...(anchorConversationId ? { anchorConversationId } : {}),
              // The cache is shared by concurrent requesters; a single
              // requester's abort must not reject the shared load.
              ...(detailSubjectCache.enabled ? {} : { signal: c.req.raw.signal }),
            },
          ),
        );
        return jsonWithResponseSizeLimit(detailSubjectWire(subject), traceOverviewMaxResponseBytes);
      } catch (err) {
        if (err instanceof TraceSubjectAnchorNotFoundError) {
          return c.json({ error: 'trace not found' }, 404);
        }
        if (err instanceof AnchorTraceNotFoundError) {
          return c.json({ error: 'anchor trace not found in conversation' }, 409);
        }
        throw err;
      }
    };
  }

  function getConversationDetailSubjectRoute(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const conversationId = routeParam(c, 'conversationId');
      if (!conversationId) return missingRouteParam(c, 'conversationId');
      const query = c.req.query();
      const anchorSpanId = query['anchorSpanId']?.trim() || undefined;
      const anchorTraceId = query['anchorTraceId']?.trim() || undefined;
      const trajectoryLimit = clampInt(query['trajectoryLimit'], 50, 1, 50);
      const cacheKey = [
        requestContext.projectId,
        conversationId,
        anchorSpanId ?? '',
        anchorTraceId ?? '',
        trajectoryLimit,
      ].join('\u0000');
      try {
        const subject = await detailSubjectCache.getOrLoad(cacheKey, () =>
          getConversationDetailSubject(
            {
              summaryQueryService: opts.summaryQueryService,
              tracePayloadReader: opts.traceStore,
            },
            requestContext.projectId,
            conversationId,
            {
              anchorSpanId,
              anchorTraceId,
              trajectoryLimit,
              // The cache is shared by concurrent requesters; a single
              // requester's abort must not reject the shared load.
              ...(detailSubjectCache.enabled ? {} : { signal: c.req.raw.signal }),
            },
          ),
        );
        return jsonWithResponseSizeLimit(detailSubjectWire(subject), traceOverviewMaxResponseBytes);
      } catch (err) {
        if (
          err instanceof ConversationDetailNotFoundError ||
          err instanceof AnchorTraceNotFoundError
        ) {
          return c.json({ error: 'session not found' }, 404);
        }
        throw err;
      }
    };
  }

  /**
   * The domain speaks object cursors; the wire speaks opaque strings,
   * identical to the paginated trajectory endpoint.
   */
  function detailSubjectWire(subject: TraceDetailSubject) {
    return {
      ...subject,
      trajectoryPagination: {
        limit: subject.trajectoryPagination.limit,
        prevCursor: subject.trajectoryPagination.prevCursor
          ? encodeConversationTrajectoryCursor(subject.trajectoryPagination.prevCursor)
          : null,
        nextCursor: subject.trajectoryPagination.nextCursor
          ? encodeConversationTrajectoryCursor(subject.trajectoryPagination.nextCursor)
          : null,
      },
    };
  }

  function getSpan(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      const traceId = routeParam(c, 'traceId');
      if (!traceId) return missingRouteParam(c, 'traceId');
      const spanId = routeParam(c, 'spanId');
      if (!spanId) return missingRouteParam(c, 'spanId');
      const startedAt = parseOptionalEpochMs(c.req.query('startedAt'));
      const range =
        startedAt !== undefined
          ? { startMs: startedAt - DAY_MS, endMs: startedAt + DAY_MS }
          : undefined;
      const span = await opts.traceStore.getSpan(requestContext.projectId, traceId, spanId, {
        signal: c.req.raw.signal,
        ...(range ? { range } : {}),
      });
      if (!span) return c.json({ error: 'span not found' }, 404);
      return c.json(span);
    };
  }

  function getTraceAttachment(scope: TraceRouteScope) {
    return async (c: Context) => {
      const requestContext = await resolveTraceRequestContext(c, scope);
      if (isResponse(requestContext)) return requestContext;
      if (!opts.blobStore) {
        return c.json({ error: 'blob storage is not configured' }, 503);
      }

      const contentHash = routeParam(c, 'contentHash');
      if (!contentHash) return missingRouteParam(c, 'contentHash');
      const traceId = routeParam(c, 'traceId');
      if (!traceId) return missingRouteParam(c, 'traceId');
      const spanId = routeParam(c, 'spanId');
      if (!spanId) return missingRouteParam(c, 'spanId');
      const span = await opts.traceStore.getSpan(requestContext.projectId, traceId, spanId, {
        signal: c.req.raw.signal,
      });
      const attachment = findTraceAttachmentReference(span, contentHash);
      if (!attachment) return c.json({ error: 'attachment not found' }, 404);

      if (
        !isProjectTraceAttachmentBlobKey(attachment.blobKey, requestContext.projectId, contentHash)
      ) {
        return c.json({ error: 'attachment not found' }, 404);
      }
      const body = await readBlobResponseBody(opts.blobStore, attachment.blobKey);
      if (body === null) return c.json({ error: 'attachment not found' }, 404);

      return new Response(body, {
        headers: {
          'content-type': safeAttachmentContentType(attachment.mimeType),
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
        },
      });
    };
  }

  async function resolveTraceRequestContext(
    c: Context,
    scope: TraceRouteScope,
  ): Promise<RequestContext | Response> {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      scope.requestedProjectId?.(c),
    );
    if (isResponse(requestContext)) return requestContext;
    if (scope.apiKeyOnly && requestContext.actor.type !== 'api_key') {
      const publicApiKeyError = requirePublicApiKey(requestContext);
      if (publicApiKeyError) return publicApiKeyError;
    }
    const capabilityError = requireApiKeyCapability(requestContext, 'telemetry:read');
    return capabilityError ?? requestContext;
  }

  return app;
}

/** Validate a trajectory step content batch request body; return a Response on error. */
function parseTrajectoryStepContentRefs(body: unknown): TrajectoryStepContentRef[] | Response {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { refs?: unknown }).refs)) {
    return new Response(JSON.stringify({ error: 'body must contain a refs array' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  const rawRefs = (body as { refs: unknown[] }).refs;
  if (rawRefs.length === 0) return [];
  if (rawRefs.length > MAX_TRAJECTORY_CONTENT_REFS) {
    return new Response(
      JSON.stringify({
        error: `at most ${MAX_TRAJECTORY_CONTENT_REFS} content refs per request`,
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    );
  }
  const refs: TrajectoryStepContentRef[] = [];
  for (const value of rawRefs) {
    if (!value || typeof value !== 'object') return invalidContentRef();
    const candidate = value as Record<string, unknown>;
    const currentSpan = parseTraceSpanKey(candidate['currentSpan']);
    const previousSpan =
      candidate['previousSpan'] === null ? null : parseTraceSpanKey(candidate['previousSpan']);
    if (!currentSpan || (candidate['previousSpan'] !== null && !previousSpan)) {
      return invalidContentRef();
    }
    refs.push({ currentSpan, previousSpan });
  }
  return refs;
}

function parseTraceSpanKey(value: unknown): { traceId: string; spanId: string } | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate['traceId'] !== 'string' ||
    !candidate['traceId'].trim() ||
    typeof candidate['spanId'] !== 'string' ||
    !candidate['spanId'].trim()
  ) {
    return null;
  }
  return { traceId: candidate['traceId'], spanId: candidate['spanId'] };
}

function invalidContentRef(): Response {
  return new Response(
    JSON.stringify({
      error: 'each ref needs a currentSpan key and a nullable previousSpan key',
    }),
    { status: 400, headers: { 'content-type': 'application/json' } },
  );
}
