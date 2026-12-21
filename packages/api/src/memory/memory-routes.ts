import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isMemoryKind,
  isMemoryStatus,
  MEMORY_CONTENT_MAX_LENGTH,
  MEMORY_TITLE_MAX_LENGTH,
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
  type FileSyncEntryInput,
  type MemoryService,
} from './memory-service.js';

export interface MemoryRoutesOptions {
  authResolver?: AuthResolver;
  service: MemoryService;
}

const MAX_QUERY_LENGTH = 200;
const MAX_SYNC_ENTRIES = 200;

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
        // The management list defaults to every lifecycle state so the Workbench
        // tabs and file sync see both active and invalidated rows.
        status: status ?? 'all',
        ...(query?.trim() ? { query } : {}),
        limit,
        offset,
      });
      return c.json({ memories });
    };
  }

  // Bounded context block used by hook/dsh automatic injection and SDKs.
  function memoryContext(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'read', scope);
      if (isResponse(ctx)) return ctx;
      const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
      const limit = c.req.query('limit') ? parseLimit(c.req.query('limit'), 8) : undefined;
      const layer = c.req.query('layer') === 'baseline' ? 'baseline' : 'recall';
      const context = await service.injectionContext(ctx.projectId, {
        ...(query?.trim() ? { query } : {}),
        ...(limit ? { limit } : {}),
        layer,
      });
      return c.json({ memories: context.memories, context: context.text });
    };
  }

  // Agent retrieval surface over stored memories.
  function searchMemories(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'read', scope);
      if (isResponse(ctx)) return ctx;
      const kind = parseKind(c.req.query('kind'));
      if (c.req.query('kind') && !kind) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory kind');
      }
      const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
      const limit = parseLimit(c.req.query('limit'), 20);
      const memories = await service.search(ctx.projectId, {
        ...(kind ? { kind } : {}),
        ...(query?.trim() ? { query } : {}),
        limit,
      });
      return c.json({ memories });
    };
  }

  // File ↔ database reconciliation push: upsert MEMORY.md statements. Requires
  // write; the local plugin degrades to pull-only when the key lacks it.
  function syncMemories(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'write', scope);
      if (isResponse(ctx)) return ctx;
      const body = await readJsonObject(c.req.raw);
      if (body instanceof Response) return body;
      const entries = parseSyncEntries(body);
      if ('error' in entries) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', entries.error);
      }
      const result = await service.syncFromFile(ctx.projectId, entries.entries, Date.now());
      return c.json({
        created: result.created,
        updated: result.updated,
        upserted: result.created + result.updated,
        // Fingerprints rejected because a global deletion tombstone forbids revival.
        tombstonedFingerprints: result.tombstonedFingerprints,
        // Fingerprints already owned by a different row (converged, not written).
        conflictedFingerprints: result.conflictedFingerprints,
        // Server ids keyed by fingerprint so the plugin can stamp file anchors.
        synced: result.records.map((record) => ({
          id: record.id,
          fingerprint: record.fingerprint,
        })),
      });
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
      const patch = parseMemoryPatch(body);
      if (patch.error) return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', patch.error);
      const memoryId = c.req.param('memoryId') ?? '';
      try {
        const memory = await service.revise(ctx.projectId, memoryId, patch, Date.now());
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
      const removed = await service.forget(ctx.projectId, c.req.param('memoryId') ?? '');
      if (!removed) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
      return c.json({ deleted: true });
    };
  }

  // Key-derived public routes (project comes from the key), mirroring
  // /v1/traces. Static segments are registered before :memoryId.
  app.get('/v1/memories', listMemories(publicApiScope));
  app.get('/v1/memories/context', memoryContext(publicApiScope));
  app.get('/v1/memories/search', searchMemories(publicApiScope));
  app.post('/v1/memories/sync', syncMemories(publicApiScope));
  app.get('/v1/memories/:memoryId', getMemory(publicApiScope));
  app.patch('/v1/memories/:memoryId', patchMemory(publicApiScope));
  app.delete('/v1/memories/:memoryId', deleteMemory(publicApiScope));

  // Project-qualified Workbench/session twins.
  app.get('/v1/projects/:projectId/memories', listMemories(projectRouteScope));
  app.get('/v1/projects/:projectId/memories/context', memoryContext(projectRouteScope));
  app.get('/v1/projects/:projectId/memories/search', searchMemories(projectRouteScope));
  app.post('/v1/projects/:projectId/memories/sync', syncMemories(projectRouteScope));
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

function parseMemoryPatch(body: Record<string, unknown>): {
  content?: string;
  title?: string | null;
  status?: MemoryStatus;
  error?: string;
} {
  const patch: { content?: string; title?: string | null; status?: MemoryStatus } = {};
  if (body['status'] !== undefined) {
    if (!isMemoryStatus(body['status'])) {
      return { error: 'status must be one of: active, invalid' };
    }
    patch.status = body['status'];
  }
  if (body['content'] !== undefined) {
    if (
      typeof body['content'] !== 'string' ||
      body['content'].trim().length < 8 ||
      body['content'].length > MEMORY_CONTENT_MAX_LENGTH
    ) {
      return {
        error: `content must be a string of 8–${MEMORY_CONTENT_MAX_LENGTH} characters`,
      };
    }
    patch.content = body['content'].trim();
  }
  if (body['title'] !== undefined) {
    if (body['title'] !== null && typeof body['title'] !== 'string') {
      return { error: 'title must be a string or null' };
    }
    if (typeof body['title'] === 'string' && body['title'].length > MEMORY_TITLE_MAX_LENGTH) {
      return { error: `title must be at most ${MEMORY_TITLE_MAX_LENGTH} characters` };
    }
    patch.title = typeof body['title'] === 'string' ? body['title'] : null;
  }
  return patch;
}

function parseSyncEntries(
  body: Record<string, unknown>,
): { entries: FileSyncEntryInput[] } | { error: string } {
  const raw = body['entries'];
  if (!Array.isArray(raw)) return { error: 'entries must be an array' };
  if (raw.length === 0) return { entries: [] };
  if (raw.length > MAX_SYNC_ENTRIES) {
    return { error: `entries must contain at most ${MAX_SYNC_ENTRIES} items` };
  }
  const entries: FileSyncEntryInput[] = [];
  for (const [index, item] of raw.entries()) {
    if (typeof item !== 'object' || item === null) {
      return { error: `entries[${index}] must be an object` };
    }
    const record = item as Record<string, unknown>;
    if (!isMemoryKind(record['kind'])) {
      return { error: `entries[${index}].kind is not a known memory kind` };
    }
    if (typeof record['content'] !== 'string') {
      return { error: `entries[${index}].content must be a string` };
    }
    const content = record['content'].trim();
    if (content.length < 8 || content.length > MEMORY_CONTENT_MAX_LENGTH) {
      return {
        error: `entries[${index}].content must be 8–${MEMORY_CONTENT_MAX_LENGTH} characters`,
      };
    }
    const topics = Array.isArray(record['topics'])
      ? record['topics'].filter((t): t is string => typeof t === 'string').slice(0, 12)
      : [];
    const confidence =
      typeof record['confidence'] === 'number' && Number.isFinite(record['confidence'])
        ? Math.min(1, Math.max(0, record['confidence']))
        : undefined;
    const source =
      typeof record['source'] === 'string' ? record['source'].slice(0, 200) : undefined;
    const id = parseSyncId(record['id']);
    entries.push({
      kind: record['kind'],
      content,
      topics,
      ...(confidence !== undefined ? { confidence } : {}),
      ...(source ? { source } : {}),
      ...(id ? { id } : {}),
    });
  }
  return { entries };
}

const SYNC_ID_PATTERN = /^mmem[0-9a-z]{13}$/;

function parseSyncId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return SYNC_ID_PATTERN.test(trimmed) ? trimmed : null;
}
