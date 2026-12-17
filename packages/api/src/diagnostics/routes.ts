import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { resolveTimeRange } from '@provon/observability/time-range';
import { findingStatsBucketMs } from '@provon/diagnostics/findings/stats';
import type {
  FindingFilters,
  FindingStore,
  FindingListOptions,
} from '@provon/diagnostics/findings/store';
import { FINDING_RESOLUTION_STATUSES, FINDING_REVIEW_STATUSES } from '@provon/diagnostics/types';
import {
  FindingHandoffError,
  type FindingHandoffService,
  workItemBlocksFindingLifecycle,
  type FindingWorkItem,
  type FindingWorkItemStore,
  type FindingWorkItemSyncService,
} from '@provon/diagnostics/work-items';
import {
  DiagnosticDiscoveryError,
  type DiagnosticRuleEnqueuer,
} from './diagnostic-rule-service.js';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import {
  attachCausalRelations,
  attachListRepairState,
  enrichWithCausalAndHistory,
  toFindingView,
  type FindingWithWorkItem,
  type FindingWorkItemSyncResponse,
} from '@provon/diagnostics/findings/views';
import {
  encodeFindingCursor,
  parseEnum,
  parseFindingStages,
  parseFindingTrackers,
  parseFindingCursor,
  parseFindingSearchText,
  parseFindingQueue,
  parseFindingSeverities,
  parseFindingSeverityList,
  parseFindingUpdate,
  parseLimit,
  parseMinConfidence,
  parseMinDiagnosticScore,
  parseOnDemandRuleRun,
  parseRuleBackfill,
  parseRuleDryRun,
  parseTimestamp,
  parseWorkItemCreate,
} from './inputs.js';
import {
  diagnosticRuleErrorResponse,
  discoveryErrorResponse,
  findingNotFoundResponse,
  findingHandoffErrorResponse,
  rulesUnavailableResponse,
  workItemNotFoundResponse,
  workItemsUnavailableResponse,
} from './error-responses.js';
import { DiagnosticRuleDryRunRuleNotFoundError, runDiagnosticRuleDryRun } from './rule-dry-run.js';

export interface DiagnosticsRoutesOptions {
  authResolver?: AuthResolver;
  findingStore: FindingStore;
  findingWorkItemStore: FindingWorkItemStore;
  ruleService?: DiagnosticRuleEnqueuer;
  findingHandoffService?: FindingHandoffService;
  findingWorkItemSyncService?: Pick<FindingWorkItemSyncService, 'syncOne'>;
}

export function createDiagnosticsRoutes(options: DiagnosticsRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();

  app.get('/v1/projects/:projectId/diagnostics/findings', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;

    const listOptions = parseListFindingsQuery(c);
    if (listOptions instanceof Response) return listOptions;

    const page = await options.findingStore.listFindings(ctx.projectId, listOptions);
    const findingIds = page.items.map((finding) => finding.id);
    const [handoffs, workItems] = await Promise.all([
      options.findingWorkItemStore.listCurrentHandoffsForFindingIds(ctx.projectId, findingIds),
      options.findingWorkItemStore.listPrimaryForFindingIds(ctx.projectId, findingIds),
    ]);
    const items = attachListRepairState(page.items, handoffs, workItems);
    const causalRelations = await options.findingStore.listCurrentCausalRelations(
      ctx.projectId,
      page.items.map((finding) => finding.id),
    );
    const enriched = attachCausalRelations(items, causalRelations);
    return c.json({
      findings: enriched,
      pagination: {
        limit: page.limit,
        nextCursor: page.nextCursor ? encodeFindingCursor(page.nextCursor) : null,
      },
    });
  });

  app.get('/v1/projects/:projectId/diagnostics/findings/counts', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;

    const filters = parseFindingFilters(c);
    if (filters instanceof Response) return filters;
    return c.json(await options.findingStore.getFindingFilterCounts(ctx.projectId, filters));
  });

  // Registered before `findings/:findingId` so static segments are never treated as finding ids.
  app.get('/v1/projects/:projectId/diagnostics/findings/stats', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;

    const query = c.req.query();
    const filters = parseFindingFilters(c, { lenientSeverity: true });
    if (filters instanceof Response) return filters;
    const fallbackRange = resolveTimeRange(query['range']?.trim());
    const range = {
      startMs: filters.lastSeenAfter ?? fallbackRange.startMs,
      endMs: filters.lastSeenBefore ?? fallbackRange.endMs,
    };
    const stats = await options.findingStore.getFindingStats(ctx.projectId, {
      range,
      bucketMs: findingStatsBucketMs(range),
      queue: filters.queue,
      reviewStatus: filters.reviewStatus,
      resolutionStatus: filters.resolutionStatus,
      severities: filters.severities,
      stages: filters.stages,
      trackers: filters.trackers,
      searchText: filters.searchText,
      minScore: filters.minScore,
    });
    return c.json(stats);
  });

  app.get('/v1/projects/:projectId/diagnostics/findings/:findingId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const finding = await options.findingStore.getFinding(ctx.projectId, c.req.param('findingId'));
    if (!finding) return findingNotFoundResponse();
    const [handoff, workItem] = await Promise.all([
      options.findingWorkItemStore.getCurrentHandoffForFinding(ctx.projectId, finding.id),
      options.findingWorkItemStore.getPrimaryForFinding(ctx.projectId, finding.id),
    ]);
    const view = await enrichWithCausalAndHistory(options.findingStore, ctx.projectId, {
      ...toFindingView(finding),
      handoff,
      workItem,
    });
    return c.json(view satisfies FindingWithWorkItem);
  });

  app.patch('/v1/projects/:projectId/diagnostics/findings/:findingId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const input = parseFindingUpdate(payload);
    if (input instanceof Response) return input;

    const findingId = c.req.param('findingId');
    if (input.reviewStatus === 'dismissed' || input.resolutionStatus === 'resolved') {
      const workItem = await options.findingWorkItemStore.getPrimaryForFinding(
        ctx.projectId,
        findingId,
      );
      if (workItemBlocksFindingLifecycle(workItem)) {
        return input.reviewStatus === 'dismissed'
          ? jsonErrorResponse(
              409,
              'ACTIVE_WORK_ITEM',
              'A Finding with an active work item cannot be dismissed.',
            )
          : jsonErrorResponse(
              409,
              'WORK_ITEM_NOT_DONE',
              'The external work item must be done before the Finding can be verified.',
            );
      }
    }

    const finding = await options.findingStore.updateFinding(ctx.projectId, findingId, input);
    if (!finding) return findingNotFoundResponse();
    const [handoff, workItem] = await Promise.all([
      options.findingWorkItemStore.getCurrentHandoffForFinding(ctx.projectId, finding.id),
      options.findingWorkItemStore.getPrimaryForFinding(ctx.projectId, finding.id),
    ]);
    const view = await enrichWithCausalAndHistory(options.findingStore, ctx.projectId, {
      ...toFindingView(finding),
      handoff,
      workItem,
    });
    return c.json(view satisfies FindingWithWorkItem);
  });

  app.post('/v1/projects/:projectId/diagnostics/findings/discover', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const ruleService = options.ruleService;
    if (!ruleService) return rulesUnavailableResponse();
    try {
      const result = await ruleService.discoverLatestFindings(ctx.projectId);
      return c.json(result, 202);
    } catch (error) {
      if (error instanceof DiagnosticDiscoveryError) return discoveryErrorResponse(error);
      return diagnosticRuleErrorResponse(error);
    }
  });

  app.get('/v1/projects/:projectId/diagnostics/analysis-runs/:conversationId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    if (!options.ruleService) return rulesUnavailableResponse();
    try {
      const result = await options.ruleService.getRun(
        ctx.projectId,
        c.req.param('conversationId'),
        c.req.query('revision') ?? '',
      );
      return c.json({ ...result, findings: result.findings.map(toFindingView) });
    } catch (error) {
      return diagnosticRuleErrorResponse(error);
    }
  });

  app.get('/v1/projects/:projectId/diagnostics/rules', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const ruleService = options.ruleService;
    if (!ruleService) return rulesUnavailableResponse();
    return c.json({ rules: await ruleService.listRules(ctx.projectId) });
  });

  app.get('/v1/projects/:projectId/diagnostics/rules/:ruleId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const ruleService = options.ruleService;
    if (!ruleService) return rulesUnavailableResponse();
    const rule = await ruleService.getRule(ctx.projectId, c.req.param('ruleId'));
    if (!rule) return ruleNotFoundResponse();
    return c.json(rule);
  });

  app.post('/v1/projects/:projectId/diagnostics/analysis-runs', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const ruleService = options.ruleService;
    if (!ruleService) return rulesUnavailableResponse();
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const input = parseOnDemandRuleRun(payload);
    if (input instanceof Response) return input;
    try {
      return c.json(await ruleService.enqueueOnDemandRuns(ctx.projectId, input), 202);
    } catch (error) {
      if (error instanceof DiagnosticDiscoveryError) return discoveryErrorResponse(error);
      return diagnosticRuleErrorResponse(error);
    }
  });

  app.post('/v1/projects/:projectId/diagnostics/rules/:ruleId/backfill-requests', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const ruleService = options.ruleService;
    if (!ruleService) return rulesUnavailableResponse();
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const window = parseRuleBackfill(payload);
    if (window instanceof Response) return window;

    const idempotencyKey = c.req.header('idempotency-key');
    try {
      return c.json(
        await ruleService.enqueueBackfill(ctx.projectId, c.req.param('ruleId'), {
          ...window,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        }),
        202,
      );
    } catch (error) {
      return diagnosticRuleErrorResponse(error);
    }
  });

  // Read-only deterministic preview: runs the detector layer on a tiny sample
  // conversation without model review, persistence, or the backfill pipeline.
  app.post('/v1/projects/:projectId/diagnostics/rules/:ruleId/dry-run', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const input = parseRuleDryRun(payload);
    if (input instanceof Response) return input;
    try {
      const result = runDiagnosticRuleDryRun(c.req.param('ruleId'), input.messages, ctx.projectId);
      return c.json(result);
    } catch (error) {
      if (error instanceof DiagnosticRuleDryRunRuleNotFoundError) return ruleNotFoundResponse();
      throw error;
    }
  });

  app.get('/v1/projects/:projectId/diagnostics/findings/:findingId/work-items', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const findingId = c.req.param('findingId');
    const finding = await options.findingStore.getFinding(ctx.projectId, findingId);
    if (!finding) return findingNotFoundResponse();
    return c.json({
      workItems: await options.findingWorkItemStore.listForFinding(ctx.projectId, findingId),
    });
  });

  app.get(
    '/v1/projects/:projectId/diagnostics/findings/:findingId/work-items/:workItemId',
    async (c) => {
      const ctx = await resolveAccess(c, 'read');
      if (isResponse(ctx)) return ctx;
      const workItem = await options.findingWorkItemStore.get(
        ctx.projectId,
        c.req.param('workItemId'),
      );
      if (!workItem || workItem.findingId !== c.req.param('findingId')) {
        return workItemNotFoundResponse();
      }
      return c.json({ workItem });
    },
  );

  app.post('/v1/projects/:projectId/diagnostics/findings/:findingId/handoffs', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const service = options.findingHandoffService;
    if (!service) return workItemsUnavailableResponse();
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    const command = parseWorkItemCreate(payload);
    if (command instanceof Response) return command;
    try {
      const workItem = await service.start(ctx.projectId, c.req.param('findingId'), command);
      return findingWithWorkItemResponse(c, ctx, workItem, 201);
    } catch (error) {
      if (error instanceof FindingHandoffError) return findingHandoffErrorResponse(error);
      throw error;
    }
  });

  app.post(
    '/v1/projects/:projectId/diagnostics/findings/:findingId/handoffs/:handoffId/retry',
    async (c) => {
      const ctx = await resolveAccess(c, 'write');
      if (isResponse(ctx)) return ctx;
      const service = options.findingHandoffService;
      if (!service) return workItemsUnavailableResponse();
      try {
        const workItem = await service.retry(
          ctx.projectId,
          c.req.param('findingId'),
          c.req.param('handoffId'),
        );
        return findingWithWorkItemResponse(c, ctx, workItem, 200);
      } catch (error) {
        if (error instanceof FindingHandoffError) return findingHandoffErrorResponse(error);
        throw error;
      }
    },
  );

  app.post(
    '/v1/projects/:projectId/diagnostics/findings/:findingId/work-items/:workItemId/replacements',
    async (c) => {
      const ctx = await resolveAccess(c, 'write');
      if (isResponse(ctx)) return ctx;
      const service = options.findingHandoffService;
      if (!service) return workItemsUnavailableResponse();
      const payload = await readJsonObject(c.req.raw);
      if (payload instanceof Response) return payload;
      const command = parseWorkItemCreate(payload);
      if (command instanceof Response) return command;
      try {
        const workItem = await service.replace(
          ctx.projectId,
          c.req.param('findingId'),
          c.req.param('workItemId'),
          command,
        );
        return findingWithWorkItemResponse(c, ctx, workItem, 201);
      } catch (error) {
        if (error instanceof FindingHandoffError) return findingHandoffErrorResponse(error);
        throw error;
      }
    },
  );

  app.post(
    '/v1/projects/:projectId/diagnostics/findings/:findingId/handoffs/:handoffId/abandon',
    async (c) => {
      const ctx = await resolveAccess(c, 'write');
      if (isResponse(ctx)) return ctx;
      const service = options.findingHandoffService;
      if (!service) return workItemsUnavailableResponse();
      try {
        await service.abandon(ctx.projectId, c.req.param('findingId'), c.req.param('handoffId'));
        const finding = await options.findingStore.getFinding(
          ctx.projectId,
          c.req.param('findingId'),
        );
        if (!finding) return findingNotFoundResponse();
        const workItem = await options.findingWorkItemStore.getPrimaryForFinding(
          ctx.projectId,
          finding.id,
        );
        const view = await enrichWithCausalAndHistory(options.findingStore, ctx.projectId, {
          ...toFindingView(finding),
          handoff: null,
          workItem,
        });
        return c.json(view);
      } catch (error) {
        if (error instanceof FindingHandoffError) return findingHandoffErrorResponse(error);
        throw error;
      }
    },
  );

  app.post(
    '/v1/projects/:projectId/diagnostics/findings/:findingId/work-items/:workItemId/sync',
    async (c) => {
      const ctx = await resolveAccess(c, 'write');
      if (isResponse(ctx)) return ctx;
      const syncService = options.findingWorkItemSyncService;
      if (!syncService) return workItemsUnavailableResponse();
      const current = await options.findingWorkItemStore.get(
        ctx.projectId,
        c.req.param('workItemId'),
      );
      if (!current || current.findingId !== c.req.param('findingId')) {
        return workItemNotFoundResponse();
      }
      const outcome = await syncService.syncOne(ctx.projectId, current.id);
      const finding = await options.findingStore.getFinding(ctx.projectId, current.findingId);
      if (!finding) return findingNotFoundResponse();
      const [handoff, workItem] = await Promise.all([
        options.findingWorkItemStore.getCurrentHandoffForFinding(ctx.projectId, finding.id),
        options.findingWorkItemStore.getPrimaryForFinding(ctx.projectId, finding.id),
      ]);
      const view = await enrichWithCausalAndHistory(options.findingStore, ctx.projectId, {
        ...toFindingView(finding),
        handoff,
        workItem,
      });
      return c.json({ outcome, finding: view } satisfies FindingWorkItemSyncResponse);
    },
  );

  async function resolveAccess(
    c: Context,
    access: 'read' | 'write',
  ): Promise<RequestContext | Response> {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    return (
      requireApiKeyCapabilityOrProjectPermission(
        requestContext,
        access === 'read' ? 'diagnostics:read' : 'diagnostics:write',
        access === 'read' ? 'project:read' : 'project:update',
      ) ?? requestContext
    );
  }

  async function findingWithWorkItemResponse(
    c: Context,
    ctx: RequestContext,
    workItem: FindingWorkItem,
    status: 200 | 201,
  ): Promise<Response> {
    const finding = await options.findingStore.getFinding(ctx.projectId, workItem.findingId);
    if (!finding) return findingNotFoundResponse();
    const handoff = await options.findingWorkItemStore.getCurrentHandoffForFinding(
      ctx.projectId,
      finding.id,
    );
    const workItemView = await enrichWithCausalAndHistory(options.findingStore, ctx.projectId, {
      ...toFindingView(finding),
      handoff,
      workItem,
    });
    return c.json(workItemView satisfies FindingWithWorkItem, status);
  }

  return app;
}

function ruleNotFoundResponse(): Response {
  return jsonErrorResponse(404, 'DIAGNOSTIC_RULE_NOT_FOUND', 'Diagnostic rule not found.');
}

/** Collects and validates every `GET /findings` filter into store options. */
function parseListFindingsQuery(c: Context): FindingListOptions | Response {
  const filters = parseFindingFilters(c);
  if (filters instanceof Response) return filters;
  const limit = parseLimit(c.req.query('limit'));
  if (limit instanceof Response) return limit;
  const cursor = parseFindingCursor(c.req.query('cursor'));
  if (cursor instanceof Response) return cursor;
  return {
    ...filters,
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor ? { cursor } : {}),
  };
}

function parseFindingFilters(
  c: Context,
  options: { lenientSeverity?: boolean } = {},
): FindingFilters | Response {
  const queue = parseFindingQueue(c.req.query('queue'));
  if (queue instanceof Response) return queue;
  const reviewStatus = parseEnum(c.req.query('reviewStatus'), FINDING_REVIEW_STATUSES);
  if (reviewStatus instanceof Response) return reviewStatus;
  const resolutionStatus = parseEnum(c.req.query('resolutionStatus'), FINDING_RESOLUTION_STATUSES);
  if (resolutionStatus instanceof Response) return resolutionStatus;
  const severities = options.lenientSeverity
    ? parseFindingSeverityList(c.req.query('severity'))
    : parseFindingSeverities(c.req.query('severity'));
  if (severities instanceof Response) return severities;
  const stages = parseFindingStages(c.req.query('stage'));
  if (stages instanceof Response) return stages;
  const trackers = parseFindingTrackers(c.req.query('tracker'));
  if (trackers instanceof Response) return trackers;
  const searchText = parseFindingSearchText(c.req.query('search'));
  if (searchText instanceof Response) return searchText;
  const minDiagnosticScore = parseMinDiagnosticScore(c.req.query('minDiagnosticScore'));
  if (minDiagnosticScore instanceof Response) return minDiagnosticScore;
  const minConfidence = parseMinConfidence(c.req.query('minConfidence'));
  if (minConfidence instanceof Response) return minConfidence;
  const lastSeenAfter = parseTimestamp(c.req.query('lastSeenAfter'), 'lastSeenAfter');
  if (lastSeenAfter instanceof Response) return lastSeenAfter;
  const lastSeenBefore = parseTimestamp(c.req.query('lastSeenBefore'), 'lastSeenBefore');
  if (lastSeenBefore instanceof Response) return lastSeenBefore;
  if (
    lastSeenAfter !== undefined &&
    lastSeenBefore !== undefined &&
    lastSeenAfter >= lastSeenBefore
  ) {
    return jsonErrorResponse(
      400,
      'INVALID_FILTER',
      'lastSeenAfter must be earlier than lastSeenBefore.',
    );
  }
  return {
    ...(queue ? { queue } : {}),
    ...(reviewStatus ? { reviewStatus } : {}),
    ...(resolutionStatus ? { resolutionStatus } : {}),
    ...(severities ? { severities } : {}),
    ...(stages ? { stages } : {}),
    ...(trackers ? { trackers } : {}),
    ...(searchText ? { searchText } : {}),
    ...(minDiagnosticScore !== undefined ? { minScore: minDiagnosticScore } : {}),
    ...(minConfidence !== undefined ? { minConfidence } : {}),
    ...(lastSeenAfter !== undefined ? { lastSeenAfter } : {}),
    ...(lastSeenBefore !== undefined ? { lastSeenBefore } : {}),
  };
}
