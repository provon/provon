import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import { WebhookService, WebhookServiceError } from './service.js';

export interface WebhookRoutesOptions {
  authResolver?: AuthResolver;
  service: WebhookService;
}

export function createWebhookRoutes(options: WebhookRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = options.authResolver ?? defaultAuthResolver();
  const service = options.service;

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

  function serviceError(error: unknown): Response {
    if (error instanceof WebhookServiceError) {
      return jsonErrorResponse(error.status, error.code, error.message);
    }
    throw error;
  }

  app.get('/v1/projects/:projectId/webhooks', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    try {
      return c.json({ webhooks: await service.listEndpoints(ctx.projectId) });
    } catch (error) {
      return serviceError(error);
    }
  });

  app.post('/v1/projects/:projectId/webhooks', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    try {
      const webhook = await service.createEndpoint(ctx.projectId, payload);
      return c.json({ webhook }, 201);
    } catch (error) {
      return serviceError(error);
    }
  });

  app.get('/v1/projects/:projectId/webhooks/:webhookId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    try {
      const record = await service.getEndpoint(ctx.projectId, c.req.param('webhookId'));
      return c.json({
        webhook: {
          id: record.id,
          name: record.name,
          url: record.url,
          events: record.events,
          enabled: record.enabled,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          lastTestedAt: record.lastTestedAt,
        },
      });
    } catch (error) {
      return serviceError(error);
    }
  });

  app.patch('/v1/projects/:projectId/webhooks/:webhookId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const payload = await readJsonObject(c.req.raw);
    if (payload instanceof Response) return payload;
    try {
      const webhook = await service.updateEndpoint(
        ctx.projectId,
        c.req.param('webhookId'),
        payload,
      );
      return c.json({ webhook });
    } catch (error) {
      return serviceError(error);
    }
  });

  app.delete('/v1/projects/:projectId/webhooks/:webhookId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    try {
      await service.deleteEndpoint(ctx.projectId, c.req.param('webhookId'));
      return c.json({ ok: true });
    } catch (error) {
      return serviceError(error);
    }
  });

  app.post('/v1/projects/:projectId/webhooks/:webhookId/rotate-secret', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    try {
      const webhook = await service.rotateSecret(ctx.projectId, c.req.param('webhookId'));
      return c.json({ webhook });
    } catch (error) {
      return serviceError(error);
    }
  });

  app.post('/v1/projects/:projectId/webhooks/:webhookId/test', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    try {
      const result = await service.sendTest(ctx.projectId, c.req.param('webhookId'));
      return c.json(result, result.ok ? 200 : 202);
    } catch (error) {
      return serviceError(error);
    }
  });

  app.get('/v1/projects/:projectId/webhooks/:webhookId/deliveries', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    try {
      const deliveries = await service.listDeliveries(ctx.projectId, c.req.param('webhookId'));
      return c.json({ deliveries });
    } catch (error) {
      return serviceError(error);
    }
  });

  app.post(
    '/v1/projects/:projectId/webhooks/:webhookId/deliveries/:deliveryId/retry',
    async (c) => {
      const ctx = await resolveAccess(c, 'write');
      if (isResponse(ctx)) return ctx;
      try {
        const delivery = await service.retryDelivery(
          ctx.projectId,
          c.req.param('deliveryId'),
          c.req.param('webhookId'),
        );
        return c.json({ delivery });
      } catch (error) {
        return serviceError(error);
      }
    },
  );

  return app;
}
