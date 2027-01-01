import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import {
  isMemoryStatus,
  isMemoryVisibility,
  normalizeMemoryTopics,
  validateMemoryContent,
  type MemoryStatus,
  type MemoryVisibility,
} from '@provon/memory';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  requirePublicApiKey,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { organizationSessionRoute } from '../session/organization-session-route.js';
import type { SessionRouteServices } from '../session/route-options.js';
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
  /** Session plumbing for the organization-scoped Workbench routes. */
  sessionServices?: SessionRouteServices;
  service: MemoryService;
  /** Offline reconciliation runner; absent when the runtime cannot run models. */
  reconciler?: MemoryReconciler;
}

const MAX_QUERY_LENGTH = 200;

interface MemoryRouteScope {
  readonly requestedProjectId?: (c: Context) => string | undefined;
  readonly apiKeyOnly?: boolean;
  /** Project-qualified routes default new memories to project isolation. */
  readonly defaultVisibility?: MemoryVisibility;
}

export function createMemoryRoutes(options: MemoryRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service = options.service;
  const projectRouteScope: MemoryRouteScope = {
    requestedProjectId: (c) => c.req.param('projectId'),
    defaultVisibility: 'project',
  };
  const publicApiScope: MemoryRouteScope = { apiKeyOnly: true, defaultVisibility: 'project' };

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
      const status = parseStatusScope(c.req.query('status'));
      if (c.req.query('status') && status === undefined) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory status');
      }
      const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
      const limit = parseLimit(c.req.query('limit'), 100);
      const offset = parseOffset(c.req.query('offset'));
      const memories = await service.list(ctx.organizationId, {
        // Project-qualified callers consume their project's visible library;
        // organization-scoped listing returns every memory in the organization.
        ...(scopedProjectId(c, scope) ? { projectId: scopedProjectId(c, scope)! } : {}),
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
      const projectId = scopedProjectId(c, scope);
      const context = await service.context(ctx.organizationId, {
        ...(projectId ? { projectId } : {}),
        ...(limit ? { limit } : {}),
      });
      return c.json({ memories: context.memories, context: context.text });
    };
  }

  function createMemory(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'write', scope);
      if (isResponse(ctx)) return ctx;
      const body = await readJsonObject(c.req.raw);
      if (body instanceof Response) return body;
      const input = parseCreateBody(body, scope.defaultVisibility ?? 'org');
      if ('error' in input) {
        return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', input.error);
      }
      const projectId = scopedProjectId(c, scope) ?? ctx.projectId;
      const visibility = input.input.visibility ?? scope.defaultVisibility ?? 'org';
      try {
        const memory = await service.create(
          ctx.organizationId,
          {
            ...input.input,
            visibility,
            projectId: visibility === 'org' ? (input.input.projectId ?? projectId) : projectId,
          },
          Date.now(),
        );
        return c.json({ memory });
      } catch (error) {
        if (error instanceof MemoryConflictError) {
          return jsonErrorResponse(409, 'MEMORY_CONFLICT', error.message);
        }
        throw error;
      }
    };
  }

  function getMemory(scope: MemoryRouteScope) {
    return async (c: Context) => {
      const ctx = await resolveAccess(c, 'read', scope);
      if (isResponse(ctx)) return ctx;
      const memory = await service.get(ctx.organizationId, c.req.param('memoryId') ?? '');
      const projectId = scopedProjectId(c, scope);
      if (!memory || (projectId && !memoryVisibleToProject(memory, projectId))) {
        return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
      }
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
      const projectId = scopedProjectId(c, scope);
      const current = await service.get(ctx.organizationId, memoryId);
      if (!current || (projectId && !memoryVisibleToProject(current, projectId))) {
        return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
      }
      try {
        const memory = await service.revise(
          ctx.organizationId,
          memoryId,
          {
            ...patch.input,
            // Project-qualified routes keep project-isolated memories in the same project.
            ...(projectId && patch.input.visibility === 'project'
              ? { projectId: current.projectId ?? projectId }
              : {}),
          },
          Date.now(),
        );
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
      const removed = await service.remove(ctx.organizationId, c.req.param('memoryId') ?? '');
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
      const projectId = scopedProjectId(c, scope) ?? ctx.projectId;
      const reconciliation = await options.reconciler.run(projectId, parsed.input);
      return c.json({ reconciliation });
    };
  }

  // Key-derived public routes (project target from the key or request header).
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

  // Organization-scoped Workbench routes: the library lists every memory in
  // the organization; project isolation applies at consumption time.
  app.get('/v1/organizations/:organizationId/memories', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => {
        const status = parseStatusScope(c.req.query('status'));
        if (c.req.query('status') && status === undefined) {
          return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', 'Unknown memory status');
        }
        const query = c.req.query('q')?.slice(0, MAX_QUERY_LENGTH);
        const limit = parseLimit(c.req.query('limit'), 100);
        const offset = parseOffset(c.req.query('offset'));
        const memories = await service.list(c.req.param('organizationId'), {
          status: status ?? 'all',
          ...(query?.trim() ? { query } : {}),
          limit,
          offset,
        });
        return c.json({ memories });
      },
    ),
  );

  app.get('/v1/organizations/:organizationId/memories/context', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => {
        const projectId = c.req.query('projectId')?.trim() || undefined;
        const limit = c.req.query('limit') ? parseLimit(c.req.query('limit'), 40) : undefined;
        const context = await service.context(c.req.param('organizationId'), {
          ...(projectId ? { projectId } : {}),
          ...(limit ? { limit } : {}),
        });
        return c.json({ memories: context.memories, context: context.text });
      },
    ),
  );

  app.post('/v1/organizations/:organizationId/memories', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const body = await readJsonObject(c.req.raw);
        if (body instanceof Response) return body;
        const parsed = parseCreateBody(body, 'org');
        if ('error' in parsed) {
          return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', parsed.error);
        }
        try {
          const memory = await service.create(
            c.req.param('organizationId'),
            parsed.input,
            Date.now(),
          );
          return c.json({ memory });
        } catch (error) {
          if (error instanceof MemoryConflictError) {
            return jsonErrorResponse(409, 'MEMORY_CONFLICT', error.message);
          }
          throw error;
        }
      },
    ),
  );

  app.get('/v1/organizations/:organizationId/memories/:memoryId', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => {
        const memory = await service.get(c.req.param('organizationId'), c.req.param('memoryId'));
        if (!memory) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
        return c.json({ memory });
      },
    ),
  );

  app.patch('/v1/organizations/:organizationId/memories/:memoryId', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const body = await readJsonObject(c.req.raw);
        if (body instanceof Response) return body;
        const patch = parsePatchBody(body);
        if ('error' in patch) {
          return jsonErrorResponse(400, 'INVALID_MEMORY_REQUEST', patch.error);
        }
        try {
          const memory = await service.revise(
            c.req.param('organizationId'),
            c.req.param('memoryId'),
            patch.input,
            Date.now(),
          );
          if (!memory) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
          return c.json({ memory });
        } catch (error) {
          if (error instanceof MemoryConflictError) {
            return jsonErrorResponse(409, 'MEMORY_CONFLICT', error.message);
          }
          throw error;
        }
      },
    ),
  );

  app.delete('/v1/organizations/:organizationId/memories/:memoryId', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const removed = await service.remove(
          c.req.param('organizationId'),
          c.req.param('memoryId'),
        );
        if (!removed) return jsonErrorResponse(404, 'MEMORY_NOT_FOUND', 'Memory not found');
        return c.json({ deleted: true });
      },
    ),
  );

  return app;
}

function scopedProjectId(c: Context, scope: MemoryRouteScope): string | undefined {
  return scope.requestedProjectId?.(c);
}

function memoryVisibleToProject(
  memory: { visibility: MemoryVisibility; projectId: string | null },
  projectId: string,
): boolean {
  return memory.visibility === 'org' || memory.projectId === projectId;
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
  defaultVisibility: MemoryVisibility,
): { input: MemoryCreateInput } | { error: string } {
  if (typeof body['content'] !== 'string') return { error: 'content must be a string' };
  const content = body['content'].trim();
  const invalid = validateMemoryContent(content);
  if (invalid) return { error: invalid };
  const pinned = parseOptionalBoolean(body['pinned']);
  if (pinned === 'invalid') return { error: 'pinned must be a boolean' };
  let visibility: MemoryVisibility | undefined;
  if (body['visibility'] !== undefined) {
    if (!isMemoryVisibility(body['visibility'])) {
      return { error: 'visibility must be one of: org, project' };
    }
    visibility = body['visibility'];
  }
  const projectId = parseOptionalProjectId(body, 'projectId');
  if (projectId === 'invalid') return { error: 'projectId must be a string or null' };
  if ((visibility ?? defaultVisibility) === 'project' && projectId === null) {
    return { error: 'projectId is required for project-scoped memories' };
  }
  const input: MemoryCreateInput = {
    content,
    ...(pinned === undefined ? {} : { pinned }),
    topics: normalizeMemoryTopics(body['topics']),
    ...(visibility ? { visibility } : {}),
    ...(projectId !== undefined ? { projectId } : {}),
  };
  return { input };
}

function parsePatchBody(
  body: Record<string, unknown>,
): { input: MemoryReviseInput } | { error: string } {
  const input: MemoryReviseInput = {};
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
  if (body['visibility'] !== undefined) {
    if (!isMemoryVisibility(body['visibility'])) {
      return { error: 'visibility must be one of: org, project' };
    }
    input.visibility = body['visibility'];
  }
  const projectId = parseOptionalProjectId(body, 'projectId');
  if (projectId === 'invalid') return { error: 'projectId must be a string or null' };
  if (projectId !== undefined) input.projectId = projectId;
  if (body['content'] !== undefined) {
    if (typeof body['content'] !== 'string') {
      return { error: 'content must be a string' };
    }
    const content = body['content'].trim();
    const invalid = validateMemoryContent(content);
    if (invalid) return { error: invalid };
    input.content = content;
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

function parseOptionalProjectId(
  body: Record<string, unknown>,
  field: string,
): string | null | undefined | 'invalid' {
  if (!(field in body) || body[field] === undefined) return undefined;
  if (body[field] === null) return null;
  if (typeof body[field] !== 'string' || !body[field].trim()) return 'invalid';
  return body[field].trim();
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
