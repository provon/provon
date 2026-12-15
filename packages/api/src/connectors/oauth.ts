import { decodeConnectorState } from './oauth-state.js';
import type { Context } from 'hono';
import { type ProjectConnectorKind } from '@provon/connectors/types';
import { ConnectorAuthorizationNotConfiguredError } from './authorization-service.js';
import { workbenchUiUrl } from '../auth/config.js';
import { assertProjectPermission } from '../auth/session-authorization.js';
import { sessionRoute } from '../session/session-route.js';
import { projectConnectorKindParam } from './inputs.js';
import type { ProjectConnectorRouteServices } from './route-services.js';

export async function connectorOAuthCallback(
  c: Context,
  services: ProjectConnectorRouteServices,
): Promise<Response> {
  return sessionRoute(c, services, async (user) => {
    const kind = projectConnectorKindParam(c.req.param('kind') ?? '');
    const url = new URL(c.req.url);
    const code = url.searchParams.get('code') ?? '';
    const projectId = await decodeConnectorState(
      services.connectorStateSecret,
      user.id,
      kind,
      url.searchParams.get('state') ?? '',
    );
    if (!projectId) {
      return c.redirect(workbenchUiUrl(services.env, '/projects'));
    }
    if (!code) {
      return c.redirect(
        workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'error')),
      );
    }
    assertProjectPermission(user, projectId, 'project:update');
    if (!services.connectorAuthorization.supports(kind)) {
      return c.redirect(
        workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'unavailable')),
      );
    }
    const redirectUri = connectorCallbackUri(url.origin, kind);
    try {
      await services.connectorAuthorization.completeOAuth({ projectId, kind, code, redirectUri });
      return c.redirect(
        workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'connected')),
      );
    } catch (error) {
      if (error instanceof ConnectorAuthorizationNotConfiguredError) {
        return c.redirect(
          workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'unconfigured')),
        );
      }
      return c.redirect(
        workbenchUiUrl(services.env, connectorAuthRedirectPath(projectId, kind, 'error')),
      );
    }
  });
}

export function connectorAuthRedirectPath(
  projectId: string,
  kind: ProjectConnectorKind,
  status: 'connected' | 'error' | 'unconfigured' | 'unavailable',
): string {
  const params = new URLSearchParams({ tracker: kind, auth: status });
  return `/projects/${encodeURIComponent(projectId)}/findings?${params.toString()}`;
}

export function connectorCallbackUri(origin: string, kind: ProjectConnectorKind): string {
  return `${origin}/v1/integrations/${encodeURIComponent(kind)}/callback`;
}
