import type { GatewayModelClient } from '../../host-adapters/gateway-model-client.js';
import type { AuthResolver } from '@provon/auth/resolver';
import {
  actorHasApiKeyCapability,
  type ApiKeyCapability,
} from '@provon/auth/credentials/api-key-capabilities';
import type { Permission } from '@provon/auth/access/permissions';
import type { RequestContext } from '@provon/auth/request-context';
import { GUARDRAIL_ENDPOINTS } from '@provon/guardrails/types';
import { isRecord } from '../../http/request/payload.js';
import {
  isResponse,
  requireProjectPermission,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import { jsonErrorResponse } from '../../http/hono/responses.js';
import { Hono, type Context } from 'hono';
import {
  assertGatewayModelPoliciesConfig,
  toGuardrailProfile,
  normalizeGatewayAutoRouterFromJson,
  normalizeGatewayGuardrailsFromJson,
  normalizeGatewayModelPoliciesFromJson,
  normalizeGatewayObservabilityFromJson,
  applyGatewayModelPolicies,
  applyGatewayObservability,
} from '../management/form-inputs.js';
import { GuardrailProfileError, parseGuardrailProfile } from '@provon/guardrails/profile';
import type { SessionRouteServices } from '../../session/route-options.js';
import type { GatewaySettingsService } from './service.js';
import type { RulesService } from '../../rules/rules-service.js';
import { organizationSessionRoute } from '../../session/organization-session-route.js';
import { sessionRoute } from '../../session/session-route.js';
import { readJsonObject, inputObject } from '../../session/request-parsing.js';
import { gatewaySettingsUpdateInput } from './inputs.js';
import {
  runGatewayGuardrailDryRun,
  type GatewayGuardrailDryRunDirection,
} from './guardrail-dry-run.js';

export interface GatewaySettingsRouteServices extends SessionRouteServices {
  gateway: GatewaySettingsService;
  guardrailModelClient?: GatewayModelClient;
  /** Unified rules store backing the guardrail profile contract. */
  rulesService?: RulesService;
}

interface GuardrailAccessCheck {
  readonly capabilities: readonly ApiKeyCapability[];
  readonly permission: Permission;
}

/**
 * Guardrail profiles are readable by Workbench sessions and by API keys that
 * carry `rules:read` (or the runtime evaluation capability); writing requires
 * `rules:write` (API key) or project update permission (session).
 */
async function resolveGuardrailAccess(
  c: Context,
  authResolver: AuthResolver,
  check: GuardrailAccessCheck,
): Promise<{ organizationId: string; context: RequestContext } | Response> {
  const projectId = c.req.param('projectId') ?? '';
  const context = await resolveRequestContext(authResolver, c.req.raw, projectId);
  if (isResponse(context)) return context;
  if (context.actor.type === 'api_key') {
    const granted = check.capabilities.some((capability) =>
      actorHasApiKeyCapability(context.actor, capability),
    );
    if (!granted) {
      return jsonErrorResponse(
        403,
        'FORBIDDEN',
        `API key missing capability: ${check.capabilities.join(' or ')}`,
      );
    }
    return { organizationId: context.organizationId, context };
  }
  const denied = requireProjectPermission(context, check.permission);
  return denied ?? { organizationId: context.organizationId, context };
}

export function createGatewaySettingsRoutes(
  services: GatewaySettingsRouteServices,
  authResolver: AuthResolver,
): Hono {
  const app = new Hono();
  const sessionServices = services;

  app.get('/v1/organizations/:organizationId/gateway/settings', async (c) =>
    sessionRoute(c, sessionServices, async (user) =>
      c.json(await services.gateway.getForUser(user, c.req.param('organizationId') ?? '')),
    ),
  );

  app.put('/v1/organizations/:organizationId/gateway/settings', async (c) =>
    sessionRoute(c, sessionServices, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = gatewaySettingsUpdateInput(inputObject(body));
      try {
        assertGatewayModelPoliciesConfig(input.config);
      } catch (error) {
        return invalidModelPolicy(c, error);
      }
      return c.json(
        await services.gateway.updateForUser(user, c.req.param('organizationId') ?? '', input),
      );
    }),
  );

  app.delete('/v1/organizations/:organizationId/gateway/settings', async (c) =>
    sessionRoute(c, sessionServices, async (user) =>
      c.json(await services.gateway.deleteForUser(user, c.req.param('organizationId') ?? '')),
    ),
  );

  app.post('/v1/organizations/:organizationId/gateway/model-policies', async (c) =>
    sessionRoute(c, sessionServices, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const organizationId = c.req.param('organizationId') ?? '';
      const existing = await services.gateway.getForUser(user, organizationId);
      const baseConfig = existing?.config ?? { providers: [] };
      let modelPolicies;
      try {
        modelPolicies = normalizeGatewayModelPoliciesFromJson(
          (inputObject(body) as Record<string, unknown>).modelPolicies,
        );
      } catch (error) {
        return invalidModelPolicy(c, error);
      }
      const config = applyGatewayModelPolicies(baseConfig, modelPolicies);
      return c.json(
        await services.gateway.updateForUser(user, organizationId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.post('/v1/organizations/:organizationId/gateway/auto-router', async (c) =>
    sessionRoute(c, sessionServices, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const organizationId = c.req.param('organizationId') ?? '';
      const existing = await services.gateway.getForUser(user, organizationId);
      const baseConfig = existing?.config ?? { providers: [] };
      const autoRouter = normalizeGatewayAutoRouterFromJson(
        (inputObject(body) as Record<string, unknown>).autoRouter,
      );
      const config = applyGatewayModelPolicies(
        baseConfig,
        baseConfig.modelPolicies ?? [],
        autoRouter,
      );
      return c.json(
        await services.gateway.updateForUser(user, organizationId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.post('/v1/organizations/:organizationId/gateway/observability', async (c) =>
    sessionRoute(c, sessionServices, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const organizationId = c.req.param('organizationId') ?? '';
      const existing = await services.gateway.getForUser(user, organizationId);
      const baseConfig = existing?.config ?? { providers: [] };
      const observability = normalizeGatewayObservabilityFromJson(inputObject(body));
      const config = applyGatewayObservability(baseConfig, observability);
      return c.json(
        await services.gateway.updateForUser(user, organizationId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.post('/v1/organizations/:organizationId/gateway/pause', async (c) =>
    sessionRoute(c, sessionServices, async (user) => {
      const organizationId = c.req.param('organizationId') ?? '';
      const existing = await services.gateway.getForUser(user, organizationId);
      const config = existing?.config ?? { providers: [] };
      return c.json(
        await services.gateway.updateForUser(user, organizationId, {
          enabled: false,
          config,
        }),
      );
    }),
  );

  app.post('/v1/organizations/:organizationId/gateway/resume', async (c) =>
    sessionRoute(c, sessionServices, async (user) => {
      const organizationId = c.req.param('organizationId') ?? '';
      const existing = await services.gateway.getForUser(user, organizationId);
      const config = existing?.config ?? { providers: [] };
      return c.json(
        await services.gateway.updateForUser(user, organizationId, {
          enabled: true,
          config,
        }),
      );
    }),
  );

  // Organization-scoped guardrail profile (Workbench Rules section).
  app.get('/v1/organizations/:organizationId/gateway/guardrails', async (c) =>
    organizationSessionRoute(
      c,
      sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => {
        const rulesService = services.rulesService;
        if (!rulesService) return rulesUnavailable();
        const document = await rulesService.getDocument(c.req.param('organizationId'));
        return c.json(toGuardrailProfile(document.enforce.settings, document.enforce.rules));
      },
    ),
  );

  app.put('/v1/organizations/:organizationId/gateway/guardrails', async (c) =>
    organizationSessionRoute(
      c,
      sessionServices,
      c.req.param('organizationId'),
      'organization:update',
      async () => {
        const rulesService = services.rulesService;
        if (!rulesService) return rulesUnavailable();
        const body = await readJsonObject(c);
        if (body instanceof Response) return body;
        let profile;
        try {
          profile = parseGuardrailProfile(inputObject(body));
        } catch (error) {
          return invalidGuardrail(c, error, 'INVALID_GUARDRAIL_PROFILE');
        }
        let normalized;
        try {
          normalized = normalizeGatewayGuardrailsFromJson({
            ...(profile.parallelChecks === undefined
              ? {}
              : { parallelChecks: profile.parallelChecks }),
            ...(profile.onEvaluationFailure === undefined
              ? {}
              : { onEvaluationFailure: profile.onEvaluationFailure }),
            ...(profile.evidenceCapture === undefined
              ? {}
              : { evidenceCapture: profile.evidenceCapture }),
            rules: profile.rules,
          });
        } catch (error) {
          return invalidGuardrail(c, error, 'INVALID_GUARDRAIL_RULE');
        }
        const document = await rulesService.replaceEnforceProfile(c.req.param('organizationId'), {
          settings: normalized.guardrails,
          rules: normalized.plugins,
        });
        return c.json(toGuardrailProfile(document.enforce.settings, document.enforce.rules));
      },
    ),
  );

  app.post('/v1/organizations/:organizationId/gateway/guardrails/dry-run', async (c) =>
    organizationSessionRoute(
      c,
      sessionServices,
      c.req.param('organizationId'),
      'organization:read',
      async () => {
        const rulesService = services.rulesService;
        if (!rulesService) return rulesUnavailable();
        const organizationId = c.req.param('organizationId');
        const body = await readJsonObject(c);
        if (body instanceof Response) return body;
        const input = inputObject(body) as Record<string, unknown>;
        return guardrailDryRun(c, services, input, organizationId, undefined, rulesService);
      },
    ),
  );

  // Project-qualified guardrail routes for API-key callers (SDK/hooks).
  app.get('/v1/projects/:projectId/gateway/guardrails', async (c) => {
    const access = await resolveGuardrailAccess(c, authResolver, {
      capabilities: ['rules:read', 'guard:invoke'],
      permission: 'project:read',
    });
    if (isResponse(access)) return access;
    const rulesService = services.rulesService;
    if (!rulesService) return rulesUnavailable();
    const document = await rulesService.getDocument(access.organizationId);
    return c.json(toGuardrailProfile(document.enforce.settings, document.enforce.rules));
  });

  app.put('/v1/projects/:projectId/gateway/guardrails', async (c) => {
    const access = await resolveGuardrailAccess(c, authResolver, {
      capabilities: ['rules:write'],
      permission: 'project:update',
    });
    if (isResponse(access)) return access;
    const rulesService = services.rulesService;
    if (!rulesService) return rulesUnavailable();
    const body = await readJsonObject(c);
    if (body instanceof Response) return body;
    let profile;
    try {
      profile = parseGuardrailProfile(inputObject(body));
    } catch (error) {
      return invalidGuardrail(c, error, 'INVALID_GUARDRAIL_PROFILE');
    }
    let normalized;
    try {
      normalized = normalizeGatewayGuardrailsFromJson({
        ...(profile.parallelChecks === undefined ? {} : { parallelChecks: profile.parallelChecks }),
        ...(profile.onEvaluationFailure === undefined
          ? {}
          : { onEvaluationFailure: profile.onEvaluationFailure }),
        ...(profile.evidenceCapture === undefined
          ? {}
          : { evidenceCapture: profile.evidenceCapture }),
        rules: profile.rules,
      });
    } catch (error) {
      return invalidGuardrail(c, error, 'INVALID_GUARDRAIL_RULE');
    }
    const document = await rulesService.replaceEnforceProfile(access.organizationId, {
      settings: normalized.guardrails,
      rules: normalized.plugins,
    });
    return c.json(toGuardrailProfile(document.enforce.settings, document.enforce.rules));
  });

  app.post('/v1/projects/:projectId/gateway/guardrails/dry-run', async (c) => {
    const access = await resolveGuardrailAccess(c, authResolver, {
      capabilities: ['rules:read', 'guard:invoke'],
      permission: 'project:read',
    });
    if (isResponse(access)) return access;
    const rulesService = services.rulesService;
    if (!rulesService) return rulesUnavailable();
    const body = await readJsonObject(c);
    if (body instanceof Response) return body;
    const input = inputObject(body) as Record<string, unknown>;
    return guardrailDryRun(
      c,
      services,
      input,
      access.organizationId,
      access.context.projectId,
      rulesService,
    );
  });

  return app;
}

async function guardrailDryRun(
  c: Context,
  services: GatewaySettingsRouteServices,
  input: Record<string, unknown>,
  organizationId: string,
  projectId: string | undefined,
  rulesService: RulesService,
): Promise<Response> {
  const direction = input.direction;
  if (direction !== 'input' && direction !== 'output') {
    return c.json(
      {
        error: {
          code: 'INVALID_GUARDRAIL_DIRECTION',
          message: 'direction must be input or output',
          details: {},
        },
      },
      400,
    );
  }
  if (input.guardrails) {
    try {
      normalizeGatewayGuardrailsFromJson(input.guardrails);
    } catch (error) {
      return c.json(
        {
          error: {
            code: 'INVALID_GUARDRAIL_RULE',
            message: error instanceof Error ? error.message : 'invalid guardrail rule',
            details: {},
          },
        },
        400,
      );
    }
  }
  const guardrails = (await rulesService.getDocument(organizationId)).enforce;
  const endpoint =
    typeof input.endpoint === 'string' &&
    GUARDRAIL_ENDPOINTS.includes(input.endpoint as (typeof GUARDRAIL_ENDPOINTS)[number])
      ? (input.endpoint as (typeof GUARDRAIL_ENDPOINTS)[number])
      : undefined;
  if (
    (input.endpoint !== undefined && !endpoint) ||
    (input.requestBody !== undefined && input.requestBody !== null && !isRecord(input.requestBody))
  )
    return c.json(
      {
        error: {
          code: 'INVALID_GUARDRAIL_SAMPLE',
          message: 'endpoint or requestBody is invalid',
          details: {},
        },
      },
      400,
    );
  const target = input.target;
  if (
    (target !== undefined &&
      !['input', 'output', 'tool_call', 'tool_result'].includes(String(target))) ||
    ((target === 'tool_call' || target === 'tool_result') &&
      (typeof input.toolName !== 'string' || !input.toolName.trim())) ||
    (input.expected !== undefined && input.expected !== 'allow' && input.expected !== 'block')
  )
    return c.json(
      {
        error: {
          code: 'INVALID_GUARDRAIL_SAMPLE',
          message: 'Invalid preview target, tool name or expected result',
          details: {},
        },
      },
      400,
    );
  const posture = input.posture === undefined ? 'enforce' : input.posture;
  if (posture !== 'audit' && posture !== 'enforce') {
    return c.json(
      {
        error: {
          code: 'INVALID_GUARDRAIL_POSTURE',
          message: 'posture must be audit or enforce',
          details: {},
        },
      },
      400,
    );
  }
  if (target === 'tool_call' && typeof input.sample === 'string') {
    try {
      JSON.parse(input.sample);
    } catch {
      return c.json(
        {
          error: {
            code: 'INVALID_GUARDRAIL_SAMPLE',
            message: 'Tool arguments must be valid JSON',
            details: {},
          },
        },
        400,
      );
    }
  }
  return c.json(
    await runGatewayGuardrailDryRun(
      { config: guardrails.settings, rules: guardrails.rules },
      {
        direction: direction as GatewayGuardrailDryRunDirection,
        posture,
        sample: input.sample,
        requestBody: isRecord(input.requestBody) ? input.requestBody : null,
        endpoint,
        guardrails: input.guardrails,
        target: target as import('@provon/guardrails/preview').GuardrailPreviewTarget | undefined,
        toolName: typeof input.toolName === 'string' ? input.toolName : undefined,
        expected: input.expected as 'allow' | 'block' | undefined,
      },
      {
        modelClient: services.guardrailModelClient,
        // Model review runs with the caller's scope; organization routes have
        // no project target and therefore run without a model-backed review.
        requestContext:
          services.guardrailModelClient && projectId
            ? {
                organizationId,
                projectId,
                actor: { type: 'system' as const },
              }
            : undefined,
      },
    ),
  );
}

function invalidModelPolicy(c: Context, error: unknown): Response {
  return c.json(
    {
      error: {
        code: 'INVALID_MODEL_POLICY',
        message: error instanceof Error ? error.message : 'invalid model policy',
        details: {},
      },
    },
    400,
  );
}

function rulesUnavailable(): Response {
  return jsonErrorResponse(
    503,
    'RULES_UNAVAILABLE',
    'The unified rules store is not configured for this deployment.',
  );
}

function invalidGuardrail(
  c: Context,
  error: unknown,
  code: 'INVALID_GUARDRAIL_PROFILE' | 'INVALID_GUARDRAIL_RULE',
): Response {
  const message = error instanceof Error ? error.message : 'invalid guardrail configuration';
  const path =
    error instanceof GuardrailProfileError
      ? error.path
      : /^rules\[\d+\](?:\.\w+)*/.exec(message)?.[0];
  return c.json(
    {
      error: {
        code,
        message,
        details: path ? { path } : {},
      },
    },
    400,
  );
}
