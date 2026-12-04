import { Hono } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { defaultAuthResolver } from '@provon/auth/resolver';
import { actorApiKeyId, actorUserId } from '@provon/auth/request-context';
import type { McpPrincipalKind, McpAction } from '@provon/mcp/policies';
import type { McpPublishState } from '@provon/mcp/tools';
import { MCP_CREDENTIAL_AUTH_METHODS, type McpCredentialAuthMethod } from '@provon/mcp/credentials';
import { requireMcpManage, requireMcpRead, mcpManagementUnavailableResponse } from '../access.js';
import {
  McpFederationUnavailableError,
  McpUpstreamTargetError,
  OpenApiImportError,
} from './service.js';
import { isResponse } from '../../auth/request-authorization.js';
import { badRequestResponse, notFoundResponse } from '../../http/hono/responses.js';
import {
  isRecord,
  optionalString,
  readJsonObject,
  requiredString,
  stringArrayField,
} from '../../http/request/payload.js';
import type {
  CreateMcpAccessPolicyInput,
  CreateMcpServerCredentialInput,
  CreateMcpServerInput,
  McpCredentialAuditActor,
  McpManagementService,
  UpdateMcpServerInput,
} from '../management-service.js';

export interface McpManagementRoutesOptions {
  authResolver?: AuthResolver;
  service?: McpManagementService;
}

const SOURCE_KINDS = ['mcp', 'openapi'] as const;
const PUBLISH_STATES: readonly McpPublishState[] = ['draft', 'published', 'deprecated', 'archived'];
/**
 * Access policies gate the data plane only: `read` (tools/list) and `invoke`
 * (tools/call). Management of servers/credentials/catalogs is governed by
 * project membership (`requireMcpManage`), not by a self-referential policy
 * action, so `manage` is intentionally not accepted here.
 */
const ACTIONS: readonly McpAction[] = ['read', 'invoke'];
const PRINCIPAL_KINDS: readonly McpPrincipalKind[] = ['user', 'api_key'];
const AUTH_METHODS: readonly McpCredentialAuthMethod[] = [...MCP_CREDENTIAL_AUTH_METHODS];

function enumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T | Response {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    return badRequestResponse(`${field} must be one of: ${allowed.join(', ')}.`, 'INVALID_FIELD');
  }
  return value as T;
}

function booleanField(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function upstreamTargetErrorResponse(error: unknown): Response | null {
  return error instanceof McpUpstreamTargetError
    ? badRequestResponse(error.message, 'MCP_INVALID_UPSTREAM')
    : null;
}

/** Project the authenticated caller onto the credential audit actor (no secret). */
function auditActor(ctx: RequestContext): McpCredentialAuditActor {
  if (ctx.actor.type === 'user') return { kind: 'user', ref: ctx.actor.userId };
  if (ctx.actor.type === 'api_key') return { kind: 'api_key', ref: ctx.actor.apiKeyId };
  return { kind: 'system', ref: 'system' };
}

/**
 * Project-scoped MCP management routes.
 *
 * There is deliberately no global (non-`:projectId`) management route: every
 * operation is addressed inside `/v1/projects/:projectId/mcp/...`. The service is
 * optional so a runtime that does not wire MCP management still type-checks;
 * hitting these routes without a service yields a 501.
 */
export function createMcpManagementRoutes(opts: McpManagementRoutesOptions): Hono {
  const app = new Hono();
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const service = opts.service;

  // --- Servers -------------------------------------------------------------
  app.get('/v1/projects/:projectId/mcp/servers', async (c) => {
    const ctx = await requireMcpRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    return c.json({ servers: await service.listServers(ctx.projectId) });
  });

  app.post('/v1/projects/:projectId/mcp/servers', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;

    const displayName = requiredString(body, 'displayName');
    if (isResponse(displayName)) return displayName;
    const sourceKind = enumValue(body.sourceKind, SOURCE_KINDS, 'sourceKind');
    if (isResponse(sourceKind)) return sourceKind;
    const baseUrl = optionalString(body.baseUrl);

    const input: CreateMcpServerInput = {
      displayName,
      sourceKind,
      baseUrl,
      openapiSpec:
        sourceKind === 'openapi' && isRecord(body.openapiSpec)
          ? (body.openapiSpec as Record<string, unknown>)
          : null,
      enabled: booleanField(body.enabled, true),
    };
    try {
      return c.json({ server: await service.createServer(ctx.projectId, input) }, 201);
    } catch (error) {
      const response = upstreamTargetErrorResponse(error);
      if (response) return response;
      throw error;
    }
  });

  app.patch('/v1/projects/:projectId/mcp/servers/:sid', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const body = await readJsonObject(c.req.raw, { allowEmpty: true });
    if (isResponse(body)) return body;

    const input: UpdateMcpServerInput = {};
    if ('displayName' in body && body.displayName !== undefined) {
      const name = requiredString(body, 'displayName');
      if (isResponse(name)) return name;
      input.displayName = name;
    }
    if ('baseUrl' in body) input.baseUrl = optionalString(body.baseUrl);
    if ('openapiSpec' in body) {
      input.openapiSpec = isRecord(body.openapiSpec)
        ? (body.openapiSpec as Record<string, unknown>)
        : null;
    }
    if ('enabled' in body) input.enabled = booleanField(body.enabled, true);

    let server;
    try {
      server = await service.updateServer(ctx.projectId, c.req.param('sid'), input);
    } catch (error) {
      const response = upstreamTargetErrorResponse(error);
      if (response) return response;
      throw error;
    }
    if (!server) return notFoundResponse('MCP server not found.', 'MCP_SERVER_NOT_FOUND');
    return c.json({ server });
  });

  app.delete('/v1/projects/:projectId/mcp/servers/:sid', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const deleted = await service.deleteServer(ctx.projectId, c.req.param('sid'));
    if (!deleted) return notFoundResponse('MCP server not found.', 'MCP_SERVER_NOT_FOUND');
    return c.body(null, 204);
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/test', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    try {
      const result = await service.testServer(ctx.projectId, c.req.param('sid'));
      return c.json(result);
    } catch (error) {
      if (error instanceof McpFederationUnavailableError) return mcpManagementUnavailableResponse();
      throw error;
    }
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/discover', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    try {
      const result = await service.discoverServer(ctx.projectId, c.req.param('sid'));
      return c.json(result);
    } catch (error) {
      if (error instanceof McpFederationUnavailableError) return mcpManagementUnavailableResponse();
      const response = upstreamTargetErrorResponse(error);
      if (response) return response;
      throw error;
    }
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/sync', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    try {
      const result = await service.syncServerCatalog(ctx.projectId, c.req.param('sid'));
      return c.json(result);
    } catch (error) {
      if (error instanceof McpFederationUnavailableError) return mcpManagementUnavailableResponse();
      const response = upstreamTargetErrorResponse(error);
      if (response) return response;
      throw error;
    }
  });

  // --- Credentials ---------------------------------------------------------
  app.get('/v1/projects/:projectId/mcp/servers/:sid/credentials', async (c) => {
    const ctx = await requireMcpRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const credentials = await service.listCredentials(ctx.projectId, c.req.param('sid'));
    return c.json({ credentials });
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/credentials', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const label = requiredString(body, 'label');
    if (isResponse(label)) return label;
    const secret = requiredString(body, 'secret');
    if (isResponse(secret)) return secret;
    const authMethod = enumValue(body.authMethod, AUTH_METHODS, 'authMethod');
    if (isResponse(authMethod)) return authMethod;
    // Credentials are always born as backup candidates: the lifecycle is
    // create(backup) → test → promote. Creating a primary directly bypasses the
    // isolated verification step and is rejected. The store itself forces
    // backup; we never forward a client-supplied role.
    if (typeof body.role === 'string') {
      return badRequestResponse(
        'Credentials cannot set a role on create; they start as backup and are promoted after testing.',
        'ROLE_ON_CREATE_FORBIDDEN',
      );
    }
    const input: CreateMcpServerCredentialInput = {
      label,
      secret,
      authMethod,
      enabled: booleanField(body.enabled, true),
    };
    const credential = await service.createCredential(
      ctx.projectId,
      c.req.param('sid'),
      input,
      auditActor(ctx),
    );
    return c.json({ credential }, 201);
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/credentials/:cid/test', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    try {
      const result = await service.testCredential(
        ctx.projectId,
        c.req.param('sid'),
        c.req.param('cid'),
        auditActor(ctx),
      );
      return c.json(result);
    } catch (error) {
      if (error instanceof McpFederationUnavailableError) return mcpManagementUnavailableResponse();
      throw error;
    }
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/credentials/:cid/pause', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const ok = await service.pauseCredential(
      ctx.projectId,
      c.req.param('sid'),
      c.req.param('cid'),
      auditActor(ctx),
    );
    if (!ok) return notFoundResponse('MCP credential not found.', 'MCP_CREDENTIAL_NOT_FOUND');
    return c.body(null, 204);
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/credentials/:cid/resume', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const ok = await service.resumeCredential(
      ctx.projectId,
      c.req.param('sid'),
      c.req.param('cid'),
      auditActor(ctx),
    );
    if (!ok) return notFoundResponse('MCP credential not found.', 'MCP_CREDENTIAL_NOT_FOUND');
    return c.body(null, 204);
  });

  app.post('/v1/projects/:projectId/mcp/servers/:sid/credentials/:cid/promote', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const credential = await service.promoteCredentialAsPrimary(
      ctx.projectId,
      c.req.param('sid'),
      c.req.param('cid'),
      auditActor(ctx),
    );
    if (!credential) {
      return notFoundResponse('MCP credential not found.', 'MCP_CREDENTIAL_NOT_FOUND');
    }
    return c.json({ credential });
  });

  app.delete('/v1/projects/:projectId/mcp/servers/:sid/credentials/:cid', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const revoked = await service.revokeCredential(
      ctx.projectId,
      c.req.param('sid'),
      c.req.param('cid'),
      auditActor(ctx),
    );
    if (!revoked) {
      return notFoundResponse('MCP credential not found.', 'MCP_CREDENTIAL_NOT_FOUND');
    }
    return c.body(null, 204);
  });

  // --- Project-wide tool catalog (Workbench read) --------------------------
  app.get('/v1/projects/:projectId/mcp/tools', async (c) => {
    const ctx = await requireMcpRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const catalog = await service.listProjectCatalogTools(ctx.projectId);
    return c.json(catalog);
  });

  // --- Tool publish-state --------------------------------------------------
  app.get('/v1/projects/:projectId/mcp/servers/:sid/tools', async (c) => {
    const ctx = await requireMcpRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const tools = await service.listTools(ctx.projectId, c.req.param('sid'));
    return c.json({ tools });
  });

  app.patch('/v1/projects/:projectId/mcp/servers/:sid/tools/:tid', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;
    const publishState = enumValue(body.publishState, PUBLISH_STATES, 'publishState');
    if (isResponse(publishState)) return publishState;
    const tool = await service.updateToolPublishState(
      ctx.projectId,
      c.req.param('sid'),
      c.req.param('tid'),
      publishState,
    );
    if (!tool) return notFoundResponse('MCP tool not found.', 'MCP_TOOL_NOT_FOUND');
    return c.json({ tool });
  });

  // --- OpenAPI import ------------------------------------------------------
  app.post('/v1/projects/:projectId/mcp/openapi/import', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;

    const specUrl = optionalString(body.specUrl);
    const specText = optionalString(body.specText);
    if ((specUrl ? 1 : 0) + (specText ? 1 : 0) !== 1) {
      return badRequestResponse(
        'Provide exactly one of specUrl (a link) or specText (uploaded file contents).',
        'INVALID_FIELD',
      );
    }

    try {
      const result = await service.importOpenApi(ctx.projectId, {
        displayName: optionalString(body.displayName) ?? undefined,
        specUrl: specUrl ?? undefined,
        specText: specText ?? undefined,
      });
      return c.json(result, 201);
    } catch (error) {
      if (error instanceof OpenApiImportError) {
        return badRequestResponse(error.message, 'INVALID_FIELD');
      }
      throw error;
    }
  });

  // --- Gateway master switch ----------------------------------------------
  app.get('/v1/projects/:projectId/mcp/settings', async (c) => {
    const ctx = await requireMcpRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    return c.json({ settings: await service.getGatewaySettings(ctx.projectId) });
  });

  app.post('/v1/projects/:projectId/mcp/pause', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    return c.json({ settings: await service.setGatewayEnabled(ctx.projectId, false) });
  });

  app.post('/v1/projects/:projectId/mcp/resume', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    return c.json({ settings: await service.setGatewayEnabled(ctx.projectId, true) });
  });

  // --- Policies ------------------------------------------------------------
  app.get('/v1/projects/:projectId/mcp/policies', async (c) => {
    const ctx = await requireMcpRead(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    return c.json({ policies: await service.listPolicies(ctx.projectId) });
  });

  app.post('/v1/projects/:projectId/mcp/policies', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const body = await readJsonObject(c.req.raw);
    if (isResponse(body)) return body;

    const effect = enumValue(body.effect, ['allow', 'deny'] as const, 'effect');
    if (isResponse(effect)) return effect;
    const principalKind = enumValue(body.principalKind, PRINCIPAL_KINDS, 'principalKind');
    if (isResponse(principalKind)) return principalKind;
    const principalRef = requiredString(body, 'principalRef');
    if (isResponse(principalRef)) return principalRef;
    // Strict: every requested action must be one of the known MCP actions. We
    // never silently strip an unknown/illegal action (e.g. `manage`) — a mixed
    // array like ['read','manage','invoke'] is a 400 and the service is never
    // called.
    const rawActions = stringArrayField(body.actions);
    const invalid = rawActions.filter((a) => !(ACTIONS as readonly string[]).includes(a));
    if (invalid.length > 0) {
      return badRequestResponse(
        `actions must only include: read, invoke. Unknown action(s): ${invalid.join(', ')}.`,
        'INVALID_FIELD',
      );
    }
    const actions = rawActions as McpAction[];
    if (actions.length === 0) {
      return badRequestResponse(
        'actions must include at least one of: read, invoke.',
        'INVALID_FIELD',
      );
    }

    const input: CreateMcpAccessPolicyInput = {
      effect,
      priority:
        typeof body.priority === 'number' && Number.isInteger(body.priority) ? body.priority : 100,
      principal: { kind: principalKind, ref: principalRef },
      serverIds: body.serverIds == null ? null : stringArrayField(body.serverIds),
      toolNames: body.toolNames == null ? null : stringArrayField(body.toolNames),
      actions,
    };
    const createdBy = actorUserId(ctx.actor) ?? actorApiKeyId(ctx.actor);
    const policy = await service.createPolicy(ctx.projectId, input, createdBy);
    return c.json({ policy }, 201);
  });

  app.delete('/v1/projects/:projectId/mcp/policies/:pid', async (c) => {
    const ctx = await requireMcpManage(authResolver, c.req.raw, c.req.param('projectId'));
    if (isResponse(ctx)) return ctx;
    if (!service) return mcpManagementUnavailableResponse();
    const deleted = await service.deletePolicy(ctx.projectId, c.req.param('pid'));
    if (!deleted) return notFoundResponse('MCP policy not found.', 'MCP_POLICY_NOT_FOUND');
    return c.body(null, 204);
  });

  return app;
}
