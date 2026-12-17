import { Hono, type Context } from 'hono';
import { defaultAuthResolver, type AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { RuleRevisionConflictError } from '@provon/rules';
import {
  isResponse,
  requireApiKeyCapabilityOrProjectPermission,
  resolveRequestContext,
} from '../auth/request-authorization.js';
import { readJsonObject } from '../http/request/payload.js';
import { jsonErrorResponse } from '../http/hono/responses.js';
import type { RulesService } from './rules-service.js';
import { parseDiagnosisRulePatch, parseEnforcementRulePatch } from './inputs.js';

export interface RulesRoutesOptions {
  authResolver?: AuthResolver;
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

  app.get('/v1/projects/:projectId/rules', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    return c.json(await service.getDocument(ctx.projectId));
  });

  app.get('/v1/projects/:projectId/rules/:ruleId', async (c) => {
    const ctx = await resolveAccess(c, 'read');
    if (isResponse(ctx)) return ctx;
    const view = await service.getRuleView(ctx.projectId, c.req.param('ruleId'));
    if (!view) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
    return c.json(view);
  });

  app.patch('/v1/projects/:projectId/rules/:ruleId', async (c) => {
    const ctx = await resolveAccess(c, 'write');
    if (isResponse(ctx)) return ctx;
    const ruleId = c.req.param('ruleId');
    const body = await readJsonObject(c.req.raw);
    if (body instanceof Response) return body;

    try {
      const view = await service.getRuleView(ctx.projectId, ruleId);
      if (!view) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');

      if (view.owner === 'enforcement') {
        const patch = parseEnforcementRulePatch(body);
        if (patch instanceof Response) return patch;
        const result = await service.patchEnforcementRule(ctx.projectId, ruleId, patch);
        if (!result) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
        return c.json(result);
      }

      if (view.owner === 'diagnosis') {
        const patch = parseDiagnosisRulePatch(body);
        if (patch instanceof Response) return patch;
        const result = await service.patchDiagnosisRule(ctx.projectId, ruleId, patch);
        if (!result) return jsonErrorResponse(404, 'RULE_NOT_FOUND', 'Rule not found');
        return c.json(result);
      }

      return jsonErrorResponse(
        400,
        'UNSUPPORTED_RULE_OWNER',
        `Unsupported rule owner: ${view.owner}`,
      );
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
      if (owner === 'enforcement') {
        const settings = await service.putEnforcementSettings(ctx.projectId, body as never);
        return c.json({ owner, settings });
      }
      if (owner === 'diagnosis') {
        const settings = await service.putDiagnosisSettings(
          ctx.projectId,
          body as { scheduling?: Record<string, unknown> },
        );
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
    return c.json(await service.reset(ctx.projectId));
  });

  return app;
}
