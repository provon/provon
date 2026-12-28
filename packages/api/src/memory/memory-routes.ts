import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isMemoryKind,
  isMemoryStatus,
  MEMORY_TITLE_MAX_LENGTH,
  normalizeMemoryTopics,
  validateMemoryContent,
  type MemoryKind,
  type MemoryStatus,
} from '@provon/memory';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import {
  MemoryConflictError,
  type MemoryCreateInput,
  type MemoryReviseInput,
  type MemoryService,
} from './memory-service.js';
import type { MemoryReconciler } from './memory-reconciliation.js';

export interface MemoryRoutesOptions {
  authResolver?: AuthResolver;
  service: MemoryService;
  /** Offline reconciliation runner; absent when the runtime cannot run models. */
  reconciler?: MemoryReconciler;
}

const MAX_QUERY_LENGTH = 200;

interface MemoryRouteScope {
  readonly requestedProjectId?: (c: Context) => string | undefined;
  readonly apiKeyOnly?: boolean;
}

export function createMemoryRoutes(options: MemoryRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service = options.service;
  const projectRouteScope: MemoryRouteScope = {
    requestedProjectId: (c) => c.req.param('projectId'),
  };
  const publicApiScope: MemoryRouteScope = { apiKeyOnly: true };

  async function resolveAccess(c: Context, access: 'read' | 'write', scope: MemoryRouteScope) {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      scope.requestedProjectId?.(c),
    );
    if (isResponse(requestContext)) return requestContext;
    if (scope.apiKeyOnly) {
      const apiKeyError = requirePublicApiKey(requestContext);
      if (apiKeyError) return apiKeyError;
    }
    return (
      requireApiKeyCapabilityOrProjectPermission(
        requestContext,
        access === 'read' ? 'memory:read' : 'memory:write',
        access === 'read' ? 'project:read' : 'project:update',
      ) ?? requestContext
    );
  }

  function listMemories(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'read', scope);
      if (isResponse(ctx)) return ctx;
      const kind = parseKind(c.req.query('kind'));
      if (c.req.query('kind') && !kind) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory kind');
      }
      const status = parseStatusScope(c.req.query('status'));
      if (c.req.query('status') && status === undefined) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory status');
      }
      const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
      const limit = parseLimit(c.req.query('limit'), 100);
      const offset = parseOffset(c.req.query('offset'));
      const memories = await service.list(ctx.projectId, {
        ...(kind ? { kind } : {}),
        // The management list defaults to every lifecycle state; agent callers
        // pass status=active explicitly.
        status: status ?? 'all',
        ...(query?.trim() ? { query } : {}),
        limit,
        offset,
      });
      return c.json({ memories });
    };
  }

  // Bounded, framed context block for session-start agent injection.
  function memoryContext(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'read', scope);
      if (isResponse(ctx)) return ctx;
      const limit = c.req.query('limit') ? parseLimit(c.req.query('limit'), 40) : undefined;
      const context = await service.context(ctx.projectId, limit ? { limit } : {});
      return c.json({ memories: context.memories, context: context.text });
    };
  }

  function createMemory(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'write', scope);
      if (isResponse(ctx)) return ctx;
      const body = await readJsonObject(c.req.raw);
      if (body instanceof Response) return body;
      const input = parseCreateBody(body);
      if ('error' in input) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', input.error);
      }
      const memory = await service.create(ctx.projectId, input.input, Date.now());
      return c.json({ memory });
    };
  }

  function getMemory(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'read', scope);
      if (isResponse(ctx)) return ctx;
      const memory = await service.get(ctx.projectId, c.req.param('memoryId') ?? '');
      if (!memory) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
      return c.json({ memory });
    };
  }

  function patchMemory(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'write', scope);
      if (isResponse(ctx)) return ctx;
      const body = await readJsonObject(c.req.raw);
      if (body instanceof Response) return body;
      const patch = parsePatchBody(body);
      if ('error' in patch) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', patch.error);
      }
      const memoryId = c.req.param('memoryId') ?? '';
      try {
        const memory = await service.revise(ctx.projectId, memoryId, patch.input, Date.now());
        if (!memory) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
        return c.json({ memory });
      } catch (error) {
        if (error instanceof MemoryConflictError) {
          return jsonErrorResponse(409, 'MEMORY_CONFLICT', error.message);
        }
        throw error;
      }
    };
  }

  function deleteMemory(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'write', scope);
      if (isResponse(ctx)) return ctx;
      const removed = await service.remove(ctx.projectId, c.req.param('memoryId') ?? '');
      if (!removed) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
      return c.json({ deleted: true });
    };
  }

  // Reconcile the active library against recent conversation evidence. Dry-run
  // (apply omitted/false) returns the validated ops without writing.
  function reconcileMemories(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'write', scope);
      if (isResponse(ctx)) return ctx;
      if (!options.reconciler) {
        return jsonErrorResponse(
          501,
          'MEMORY_RECONCILIATION_UNAVAILABLE',
          'Memory reconciliation is not configured for this runtime.',
        );
      }
      const body = await readJsonObject(c.req.raw);
      if (body instanceof Response) return body;
      const parsed = parseReconcileBody(body);
      if ('error' in parsed) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', parsed.error);
      }
      const reconciliation = await options.reconciler.run(ctx.projectId, parsed.input);
      return c.json({ reconciliation });
    };
  }

  // Key-derived public routes (project comes from the key). Static segments are
  // registered before :memoryId.
  app.get('/v1/memories', listMemories(publicApiScope));
  app.post('/v1/memories', createMemory(publicApiScope));
  app.get('/v1/memories/context', memoryContext(publicApiScope));
  app.post('/v1/memories/reconcile', reconcileMemories(publicApiScope));
  app.get('/v1/memories/:memoryId', getMemory(publicApiScope));
  app.patch('/v1/memories/:memoryId', patchMemory(publicApiScope));
  app.delete('/v1/memories/:memoryId', deleteMemory(publicApiScope));

  // Project-qualified Workbench/session twins.
  app.get('/v1/projects/:projectId/memories', listMemories(projectRouteScope));
  app.post('/v1/projects/:projectId/memories', createMemory(projectRouteScope));
  app.get('/v1/projects/:projectId/memories/context', memoryContext(projectRouteScope));
  app.post('/v1/projects/:projectId/memories/reconcile', reconcileMemories(projectRouteScope));
  app.get('/v1/projects/:projectId/memories/:memoryId', getMemory(projectRouteScope));
  app.patch('/v1/projects/:projectId/memories/:memoryId', patchMemory(projectRouteScope));
  app.delete('/v1/projects/:projectId/memories/:memoryId', deleteMemory(projectRouteScope));

  return app;
}

function parseKind(value: string | undefined): MemoryKind | undefined {
  if (!value) return undefined;
  return isMemoryKind(value) ? value : undefined;
}

function parseStatusScope(value: string | undefined): MemoryStatus | 'all' | undefined {
  if (!value) return undefined;
  if (value === 'all') return 'all';
  return isMemoryStatus(value) ? value : undefined;
}

function parseLimit(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, 200);
}

function parseOffset(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

function parseCreateBody(
  body: Record<string, unknown>,
): { input: MemoryCreateInput } | { error: string } {
  if (!isMemoryKind(body['kind'])) {
    return { error: 'kind must be a known memory kind' };
  }
  if (typeof body['content'] !== 'string') return { error: 'content must be a string' };
  const content = body['content'].trim();
  const invalid = validateMemoryContent(content);
  if (invalid) return { error: invalid };
  const parsed = parseTitle(body['title']);
  if (parsed.error) return { error: parsed.error };
  const pinned = parseOptionalBoolean(body['pinned']);
  if (pinned === 'invalid') return { error: 'pinned must be a boolean' };
  const input: MemoryCreateInput = {
    kind: body['kind'],
    content,
    ...(pinned === undefined ? {} : { pinned }),
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    topics: normalizeMemoryTopics(body['topics']),
  };
  return { input };
}

function parsePatchBody(
  body: Record<string, unknown>,
): { input: MemoryReviseInput } | { error: string } {
  const input: MemoryReviseInput = {};
  if (body['kind'] !== undefined) {
    if (!isMemoryKind(body['kind'])) return { error: 'kind must be a known memory kind' };
    input.kind = body['kind'];
  }
  if (body['status'] !== undefined) {
    if (!isMemoryStatus(body['status'])) {
      return { error: 'status must be one of: active, archived' };
    }
    input.status = body['status'];
  }
  if (body['pinned'] !== undefined) {
    if (typeof body['pinned'] !== 'boolean') return { error: 'pinned must be a boolean' };
    input.pinned = body['pinned'];
  }
  if (body['content'] !== undefined) {
    if (typeof body['content'] !== 'string') {
      return { error: 'content must be a string' };
    }
    const content = body['content'].trim();
    const invalid = validateMemoryContent(content);
    if (invalid) return { error: invalid };
    input.content = content;
  }
  if (body['title'] !== undefined) {
    const parsed = parseTitle(body['title']);
    if (parsed.error) return { error: parsed.error };
    if (parsed.title !== undefined) input.title = parsed.title;
  }
  if (body['topics'] !== undefined) {
    if (
      !Array.isArray(body['topics']) ||
      body['topics'].some((topic) => typeof topic !== 'string')
    ) {
      return { error: 'topics must be an array of strings' };
    }
    input.topics = normalizeMemoryTopics(body['topics']);
  }
  return { input };
}

function parseOptionalBoolean(value: unknown): boolean | undefined | 'invalid' {
  if (value === undefined) return undefined;
  return typeof value === 'boolean' ? value : 'invalid';
}

function parseReconcileBody(
  body: Record<string, unknown>,
): { input: { apply?: boolean; sinceMs?: number } } | { error: string } {
  const input: { apply?: boolean; sinceMs?: number } = {};
  if (body['apply'] !== undefined) {
    if (typeof body['apply'] !== 'boolean') return { error: 'apply must be a boolean' };
    input.apply = body['apply'];
  }
  if (body['sinceMs'] !== undefined) {
    const sinceMs = body['sinceMs'];
    if (typeof sinceMs !== 'number' || !Number.isFinite(sinceMs) || sinceMs < 0) {
      return { error: 'sinceMs must be a non-negative Unix timestamp in milliseconds' };
    }
    input.sinceMs = Math.floor(sinceMs);
  }
  return { input };
}

function parseTitle(value: unknown): { title?: string | null; error?: string } {
  if (value === undefined) return {};
  if (value === null) return { title: null };
  if (typeof value !== 'string') return { error: 'title must be a string or null' };
  const title = value.trim();
  if (title.length > MEMORY_TITLE_MAX_LENGTH) {
    return { error: `title must be at most ${MEMORY_TITLE_MAX_LENGTH} characters` };
  }
  return { title: title ? title : null };
}
