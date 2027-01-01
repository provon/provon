import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { RuleRevisionConflictError } from '@provon/rules';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { organizationSessionRoute } from '../session/organization-session-route.js';
import type { SessionRouteServices } from '../session/route-options.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import type { RulesService } from './rules-service.js';
import { parseCreateGuide, parseRulePatch } from './inputs.js';

export interface RulesRoutesOptions {
  authResolver?: AuthResolver;
  /** Session plumbing for the organization-scoped Workbench routes. */
  sessionServices?: SessionRouteServices;
  service: RulesService;
}

export function createRulesRoutes(options: RulesRoutesOptions): Hono {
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
        access === 'read' ? 'rules:read' : 'rules:write',
        access === 'read' ? 'project:read' : 'project:update',
      ) ?? requestContext
    );
  }

  function errorResponse(error: unknown): Response {
    if (error instanceof RuleRevisionConflictError) {
      return jsonErrorResponse(409, 'RULE_REVISION_CONFLICT', error.message);
    }
    const message = error instanceof Error ? error.message : 'Invalid rule request';
    return jsonErrorResponse(400, 'INVALID_RULE_REQUEST', message);
  }

  // Project-qualified routes resolve the project's organization: rules are
  // organization configuration shared by every project.
  app.get('/v1/projects/:projectId/rules', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    return c.json(await service.getDocument(ctx.organizationId));
  });

  app.get('/v1/projects/:projectId/rules/:ruleId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const view = await service.getRuleView(ctx.organizationId, c.req.param('ruleId'));
    if (!view) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
    return c.json(view);
  });

  app.post('/v1/projects/:projectId/rules', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const body = await readJsonObject(c.req.raw);
    if (body instanceof Response) return body;
    const input = parseCreateGuide(body);
    if (input instanceof Response) return input;
    try {
      return c.json(await service.createCustomGuide(ctx.organizationId, input.configuration), 201);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.delete('/v1/projects/:projectId/rules/:ruleId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    try {
      const outcome = await service.deleteCustomGuide(ctx.organizationId, c.req.param('ruleId'));
      if (outcome === 'not_found') {
        return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
      }
      if (outcome === 'builtin') {
        return jsonErrorResponse(
          400,
          'INVALID_RULE_REQUEST',
          'Built-in guide rules cannot be deleted.',
        );
      }
      return c.body(null, 204);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.patch('/v1/projects/:projectId/rules/:ruleId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const ruleId = c.req.param('ruleId');
    const body = await readJsonObject(c.req.raw);
    if (body instanceof Response) return body;

    try {
      const view = await service.getRuleView(ctx.organizationId, ruleId);
      if (!view) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');

      const patch = parseRulePatch(view.owner, body);
      if (patch instanceof Response) return patch;

      const result = await service.patchFamilyRule(ctx.organizationId, ruleId, view.owner, patch);
      if (!result) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
      return c.json(result);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.put('/v1/projects/:projectId/rules/family-settings/:owner', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const owner = c.req.param('owner');
    const body = await readJsonObject(c.req.raw);
    if (body instanceof Response) return body;

    try {
      if (owner === 'enforce') {
        const settings = await service.putEnforceSettings(ctx.organizationId, body as never);
        return c.json({ owner, settings });
      }
      return jsonErrorResponse(404, 'UNKNOWN_RULE_FAMILY', `Unknown rule family: ${owner}`);
    } catch (error) {
      return errorResponse(error);
    }
  });

  app.post('/v1/projects/:projectId/rules/reset', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    return c.json(await service.reset(ctx.organizationId));
  });

  // Organization-scoped Workbench routes: rules belong to the organization.
  app.get('/v1/organizations/:organizationId/rules', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => c.json(await service.getDocument(c.req.param('organizationId'))),
    ),
  );

  app.get('/v1/organizations/:organizationId/rules/:ruleId', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => {
        const view = await service.getRuleView(
          c.req.param('organizationId'),
          c.req.param('ruleId'),
        );
        if (!view) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
        return c.json(view);
      },
    ),
  );

  app.patch('/v1/organizations/:organizationId/rules/:ruleId', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const organizationId = c.req.param('organizationId');
        const ruleId = c.req.param('ruleId');
        const body = await readJsonObject(c.req.raw);
        if (body instanceof Response) return body;
        try {
          const view = await service.getRuleView(organizationId, ruleId);
          if (!view) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
          const patch = parseRulePatch(view.owner, body);
          if (patch instanceof Response) return patch;
          const result = await service.patchFamilyRule(organizationId, ruleId, view.owner, patch);
          if (!result) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
          return c.json(result);
        } catch (error) {
          return errorResponse(error);
        }
      },
    ),
  );

  app.put('/v1/organizations/:organizationId/rules/family-settings/:owner', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const organizationId = c.req.param('organizationId');
        const owner = c.req.param('owner');
        const body = await readJsonObject(c.req.raw);
        if (body instanceof Response) return body;
        try {
          if (owner === 'enforce') {
            const settings = await service.putEnforceSettings(organizationId, body as never);
            return c.json({ owner, settings });
          }
          return jsonErrorResponse(404, 'UNKNOWN_RULE_FAMILY', `Unknown rule family: ${owner}`);
        } catch (error) {
          return errorResponse(error);
        }
      },
    ),
  );

  app.post('/v1/organizations/:organizationId/rules', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const body = await readJsonObject(c.req.raw);
        if (body instanceof Response) return body;
        const input = parseCreateGuide(body);
        if (input instanceof Response) return input;
        try {
          return c.json(
            await service.createCustomGuide(c.req.param('organizationId'), input.configuration),
            201,
          );
        } catch (error) {
          return errorResponse(error);
        }
      },
    ),
  );

  app.delete('/v1/organizations/:organizationId/rules/:ruleId', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        try {
          const outcome = await service.deleteCustomGuide(
            c.req.param('organizationId'),
            c.req.param('ruleId'),
          );
          if (outcome === 'not_found') {
            return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
          }
          if (outcome === 'builtin') {
            return jsonErrorResponse(
              400,
              'INVALID_RULE_REQUEST',
              'Built-in guide rules cannot be deleted.',
            );
          }
          return c.body(null, 204);
        } catch (error) {
          return errorResponse(error);
        }
      },
    ),
  );

  app.post('/v1/organizations/:organizationId/rules/reset', async (c) =>
    organizationSessionRoute(
      c,
      options.sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => c.json(await service.reset(c.req.param('organizationId'))),
    ),
  );

  return app;
}
