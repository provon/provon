import { Hono } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import { actorUserId, type RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { readJsonObject } from '../http/request/payload.js';
import {
  parseInboxItemArchivedBody,
  parseInboxItemReadBody,
  parseInboxItemSnoozedBody,
  parseInboxItemsArchivedBody,
  parseInboxItemsReadBody,
  parseInboxNotificationPreferencesBody,
  parseInboxViewQuery,
} from './inputs.js';
import { InboxError, InboxService } from './inbox-service.js';

export interface InboxRoutesOptions {
  authResolver?: AuthResolver;
  service: InboxService;
}

/**
 * Project-scoped inbox routes: the tasks that need the signed-in member, that
 * member's read/archive/snooze handling, and their notification preferences.
 * Inbox state belongs to a person, so API keys and runners are refused.
 */
export function createInboxRoutes(options: InboxRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service = options.service;

  app.get('/v1/projects/:projectId/inbox', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const view = parseInboxViewQuery(new URL(c.req.url));
    if (isResponse(view)) return view;
    return respond(async () => {
      c.header('Cache-Control', 'no-store');
      return c.json(await service.listInbox(access.projectId, userId, view));
    });
  });

  app.post('/v1/projects/:projectId/inbox/read', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseInboxItemsReadBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const updated = await service.setItemsRead(access.projectId, userId, input.items, input.read);
      return c.json({ ok: true, updated });
    });
  });

  app.post('/v1/projects/:projectId/inbox/archive', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseInboxItemsArchivedBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      const updated = await service.setItemsArchived(
        access.projectId,
        userId,
        input.items,
        input.archived,
      );
      return c.json({ ok: true, updated });
    });
  });

  app.get('/v1/projects/:projectId/inbox/notifications', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    return respond(async () => {
      c.header('Cache-Control', 'no-store');
      return c.json({
        preferences: await service.getNotificationPreferences(access.projectId, userId),
      });
    });
  });

  app.put('/v1/projects/:projectId/inbox/notifications', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseInboxNotificationPreferencesBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      return c.json({
        preferences: await service.updateNotificationPreferences(access.projectId, userId, input),
      });
    });
  });

  app.get('/v1/projects/:projectId/inbox/tasks/:taskId', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    return respond(async () => {
      c.header('Cache-Control', 'no-store');
      return c.json({
        entry: await service.getInboxEntry(access.projectId, userId, c.req.param('taskId')),
      });
    });
  });

  app.post('/v1/projects/:projectId/inbox/tasks/:taskId/read', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseInboxItemReadBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      await service.setItemRead(
        access.projectId,
        userId,
        c.req.param('taskId'),
        input.itemId,
        input.read,
      );
      return c.json({ ok: true });
    });
  });

  app.post('/v1/projects/:projectId/inbox/tasks/:taskId/archive', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;
    const input = parseInboxItemArchivedBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      await service.setItemArchived(
        access.projectId,
        userId,
        c.req.param('taskId'),
        input.itemId,
        input.archived,
      );
      return c.json({ ok: true });
    });
  });

  app.post('/v1/projects/:projectId/inbox/tasks/:taskId/snooze', async (c) => {
    const access = await resolveAccess(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(access)) return access;
    const userId = memberUserId(access);
    if (isResponse(userId)) return userId;
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const input = parseInboxItemSnoozedBody(body);
    if (isResponse(input)) return input;
    return respond(async () => {
      await service.setItemSnoozed(
        access.projectId,
        userId,
        c.req.param('taskId'),
        input.itemId,
        input.until,
      );
      return c.json({ ok: true });
    });
  });

  return app;
}

async function resolveAccess(
  authResolver: AuthResolver,
  request: Request,
  projectId: string,
): Promise<RequestContext | Response> {
  const context = await resolveRequestContext(authResolver, request, projectId);
  if (isResponse(context)) return context;
  const denied = requireApiKeyCapabilityOrProjectPermission(
    context,
    'tasks:read',
    'project:data:read',
  );
  return denied ?? context;
}

function memberUserId(access: RequestContext): string | Response {
  const userId = actorUserId(access.actor);
  if (!userId) {
    return jsonErrorResponse(403, 'FORBIDDEN', 'Only project members have an inbox.');
  }
  return userId;
}

async function respond(action: () => Promise<Response>): Promise<Response> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof InboxError) {
      return jsonErrorResponse(error.status, error.code, error.message);
    }
    throw error;
  }
}
