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
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { MemoryConflictError, type MemoryService } from './memory-service.js';

export interface MemoryRoutesOptions {
  authResolver?: AuthResolver;
  service: MemoryService;
}

const MAX_QUERY_LENGTH = 200;

export function createMemoryRoutes(options: MemoryRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service = options.service;

  async function resolveAccess(c: Context, access: 'read' | 'write') {
    const requestContext = await resolveRequestContext(
      authResolver,
      c.req.raw,
      c.req.param('projectId'),
    );
    if (isResponse(requestContext)) return requestContext;
    return (
      requireApiKeyCapabilityOrProjectPermission(
        requestContext,
        access === 'read' ? 'memory:read' : 'memory:write',
        access === 'read' ? 'project:read' : 'project:update',
      ) ?? requestContext
    );
  }

  app.get('/v1/projects/:projectId/memories', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const kind = parseKind(c.req.query('kind'));
    if (c.req.query('kind') && !kind) {
      return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory kind');
    }
    const status = parseStatus(c.req.query('status'));
    if (c.req.query('status') && !status) {
      return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory status');
    }
    const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
    const limit = parseLimit(c.req.query('limit'), 100);
    const memories = await service.list(ctx.projectId, {
      ...(kind ? { kind } : {}),
      ...(status ? { status } : {}),
      ...(query?.trim() ? { query } : {}),
      limit,
    });
    return c.json({ memories });
  });

  // Bounded context block used by hook/dsh automatic injection.
  app.get('/v1/projects/:projectId/memories/context', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
    const limit = parseLimit(c.req.query('limit'), 8);
    const context = await service.injectionContext(ctx.projectId, {
      ...(query?.trim() ? { query } : {}),
      limit,
      now: Date.now(),
    });
    return c.json({ memories: context.memories, context: context.text });
  });

  // Agent retrieval surface (MCP search_memories): only active, unexpired
  // memories. The management list above intentionally includes every status.
  app.get('/v1/projects/:projectId/memories/search', async (c) => {
    const ctx = await resolveAccess(c, 'read');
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
      now: Date.now(),
    });
    return c.json({ memories });
  });

  app.get('/v1/projects/:projectId/memories/:memoryId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const memory = await service.get(ctx.projectId, c.req.param('memoryId') ?? '');
    if (!memory) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
    return c.json({ memory });
  });

  app.patch('/v1/projects/:projectId/memories/:memoryId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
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
  });

  app.delete('/v1/projects/:projectId/memories/:memoryId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const removed = await service.forget(ctx.projectId, c.req.param('memoryId') ?? '');
    if (!removed) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
    return c.json({ deleted: true });
  });

  return app;
}

function parseKind(value: string | undefined): MemoryKind | undefined {
  if (!value) return undefined;
  return isMemoryKind(value) ? value : undefined;
}

function parseStatus(value: string | undefined): MemoryStatus | undefined {
  if (!value) return undefined;
  return isMemoryStatus(value) ? value : undefined;
}

function parseLimit(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, 200);
}

function parseMemoryPatch(body: Record<string, unknown>): {
  content?: string;
  title?: string | null;
  status?: MemoryStatus;
  error?: string;
} {
  const patch: { content?: string; title?: string | null; status?: MemoryStatus } = {};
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
  if (body['status'] !== undefined) {
    if (!isMemoryStatus(body['status'])) return { error: 'Unknown memory status' };
    patch.status = body['status'];
  }
  return patch;
}
