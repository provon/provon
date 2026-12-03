import type { GatewayModelClient } from '../../host-adapters/gateway-model-client.js';
import { assertProjectOrganizationId } from '../../auth/session-authorization.js';
import { GUARDRAIL_ENDPOINTS } from '@provon/guardrails/types';
import { isRecord } from '../../http/request/payload.js';
import { Hono, type Context } from 'hono';
import {
  assertGatewayModelPoliciesConfig,
  gatewayGuardrailProfile,
  normalizeGatewayAutoRouterFromJson,
  normalizeGatewayGuardrailsFromJson,
  normalizeGatewayModelPoliciesFromJson,
  normalizeGatewayObservabilityFromJson,
  applyGatewayGuardrails,
  applyGatewayModelPolicies,
  applyGatewayObservability,
} from '../management/form-inputs.js';
import { GuardrailProfileError, parseGuardrailProfile } from '@provon/guardrails/profile';
import type { SessionRouteServices } from '../../session/route-options.js';
import type { GatewaySettingsService } from './service.js';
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
}

export function createGatewaySettingsRoutes(services: GatewaySettingsRouteServices): Hono {
  const app = new Hono();

  app.get('/v1/projects/:projectId/gateway/settings', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(await services.gateway.getForUser(user, c.req.param('projectId') ?? '')),
    ),
  );

  app.put('/v1/projects/:projectId/gateway/settings', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = gatewaySettingsUpdateInput(inputObject(body));
      try {
        assertGatewayModelPoliciesConfig(input.config);
      } catch (error) {
        return invalidModelPolicy(c, error);
      }
      return c.json(
        await services.gateway.updateForUser(user, c.req.param('projectId') ?? '', input),
      );
    }),
  );

  app.delete('/v1/projects/:projectId/gateway/settings', async (c) =>
    sessionRoute(c, services, async (user) =>
      c.json(await services.gateway.deleteForUser(user, c.req.param('projectId') ?? '')),
    ),
  );

  app.post('/v1/projects/:projectId/gateway/model-policies', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const projectId = c.req.param('projectId') ?? '';
      const existing = await services.gateway.getForUser(user, projectId);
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
        await services.gateway.updateForUser(user, projectId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.post('/v1/projects/:projectId/gateway/auto-router', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const projectId = c.req.param('projectId') ?? '';
      const existing = await services.gateway.getForUser(user, projectId);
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
        await services.gateway.updateForUser(user, projectId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.get('/v1/projects/:projectId/gateway/guardrails', async (c) =>
    sessionRoute(c, services, async (user) => {
      const record = await services.gateway.getForUser(user, c.req.param('projectId') ?? '');
      return c.json(gatewayGuardrailProfile(record?.config));
    }),
  );

  app.put('/v1/projects/:projectId/gateway/guardrails', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const projectId = c.req.param('projectId') ?? '';
      let profile;
      try {
        profile = parseGuardrailProfile(inputObject(body));
      } catch (error) {
        return invalidGuardrail(c, error, 'INVALID_GUARDRAIL_PROFILE');
      }
      const existing = await services.gateway.getForUser(user, projectId);
      const baseConfig = existing?.config ?? { providers: [] };
      let guardrails;
      try {
        guardrails = normalizeGatewayGuardrailsFromJson({
          mode: profile.mode,
          ...(profile.parallelChecks === undefined
            ? {}
            : { parallelChecks: profile.parallelChecks }),
          rules: profile.rules,
        });
      } catch (error) {
        return invalidGuardrail(c, error, 'INVALID_GUARDRAIL_RULE');
      }
      const config = applyGatewayGuardrails(baseConfig, guardrails);
      return c.json(
        await services.gateway.updateForUser(user, projectId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.post('/v1/projects/:projectId/gateway/guardrails/dry-run', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const input = inputObject(body) as Record<string, unknown>;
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
      const projectId = c.req.param('projectId') ?? '';
      const existing = await services.gateway.getForUser(user, projectId);
      const baseConfig = existing?.config ?? { providers: [] };
      let config = baseConfig;
      if (input.guardrails) {
        try {
          config = applyGatewayGuardrails(
            baseConfig,
            normalizeGatewayGuardrailsFromJson(input.guardrails),
          );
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
      const endpoint =
        typeof input.endpoint === 'string' &&
        GUARDRAIL_ENDPOINTS.includes(input.endpoint as (typeof GUARDRAIL_ENDPOINTS)[number])
          ? (input.endpoint as (typeof GUARDRAIL_ENDPOINTS)[number])
          : undefined;
      if (
        (input.endpoint !== undefined && !endpoint) ||
        (input.requestBody !== undefined &&
          input.requestBody !== null &&
          !isRecord(input.requestBody))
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
          config,
          {
            direction: direction as GatewayGuardrailDryRunDirection,
            sample: input.sample,
            requestBody: isRecord(input.requestBody) ? input.requestBody : null,
            endpoint,
            target: target as
              | import('@provon/guardrails/preview').GuardrailPreviewTarget
              | undefined,
            toolName: typeof input.toolName === 'string' ? input.toolName : undefined,
            expected: input.expected as 'allow' | 'block' | undefined,
          },
          {
            modelClient: services.guardrailModelClient,
            requestContext: services.guardrailModelClient
              ? {
                  organizationId: assertProjectOrganizationId(user, projectId),
                  projectId,
                  actor: { type: 'user', userId: user.id, workspace: user },
                }
              : undefined,
          },
        ),
      );
    }),
  );

  app.post('/v1/projects/:projectId/gateway/observability', async (c) =>
    sessionRoute(c, services, async (user) => {
      const body = await readJsonObject(c);
      if (body instanceof Response) return body;
      const projectId = c.req.param('projectId') ?? '';
      const existing = await services.gateway.getForUser(user, projectId);
      const baseConfig = existing?.config ?? { providers: [] };
      const observability = normalizeGatewayObservabilityFromJson(inputObject(body));
      const config = applyGatewayObservability(baseConfig, observability);
      return c.json(
        await services.gateway.updateForUser(user, projectId, {
          enabled: existing?.enabled ?? true,
          config,
        }),
      );
    }),
  );

  app.post('/v1/projects/:projectId/gateway/pause', async (c) =>
    sessionRoute(c, services, async (user) => {
      const projectId = c.req.param('projectId') ?? '';
      const existing = await services.gateway.getForUser(user, projectId);
      const config = existing?.config ?? { providers: [] };
      return c.json(
        await services.gateway.updateForUser(user, projectId, {
          enabled: false,
          config,
        }),
      );
    }),
  );

  app.post('/v1/projects/:projectId/gateway/resume', async (c) =>
    sessionRoute(c, services, async (user) => {
      const projectId = c.req.param('projectId') ?? '';
      const existing = await services.gateway.getForUser(user, projectId);
      const config = existing?.config ?? { providers: [] };
      return c.json(
        await services.gateway.updateForUser(user, projectId, {
          enabled: true,
          config,
        }),
      );
    }),
  );

  return app;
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
