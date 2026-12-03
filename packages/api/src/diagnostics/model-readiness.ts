import type { GatewayProviderFeature } from '@provon/gateway/providers/types';

export interface DiagnosticModelRequirement {
  model: string;
  features?: readonly GatewayProviderFeature[];
}
export interface DiagnosticModelReadiness {
  status: 'ready' | 'setup_required';
  model: string;
  reason: string | null;
}
export interface DiagnosticModelReadinessResolver {
  resolve(
    projectId: string,
    requirement: DiagnosticModelRequirement,
  ): Promise<DiagnosticModelReadiness>;
}

import type { RequestContext } from '@provon/auth/request-context';
import {
  buildGatewayCapabilityMatrix,
  type GatewayCapabilityMatrixResolver,
} from '@provon/gateway/providers/capabilities';
import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type { GatewayProjectRuntimeResolver } from '@provon/gateway/routing/types';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import {
  addCustomProvidersToCatalog,
  buildGatewayModelSelectionManifest,
  buildGatewayProviderCatalog,
} from '../gateway/catalog/index.js';

export interface GatewayDiagnosticModelReadinessOptions {
  projectOrganizations: ProjectOrganizationResolver;
  projectRuntimeResolver?: GatewayProjectRuntimeResolver;
  capabilityMatrixResolver?: GatewayCapabilityMatrixResolver;
  providerRegistry?: GatewayProviderManifestRegistry;
}

export function createGatewayDiagnosticModelReadinessResolver(
  opts: GatewayDiagnosticModelReadinessOptions,
): DiagnosticModelReadinessResolver {
  return {
    resolve: async (projectId, requirement) => {
      const model = requirement.model.trim();
      if (!model) return setupRequired(model, 'Select a model before enabling this analysis.');

      const requestContext: RequestContext = {
        organizationId: await opts.projectOrganizations.resolveOrganizationId(projectId),
        projectId,
        actor: { type: 'system' },
      };
      const request = new Request('http://provon.internal/v1/chat/completions');
      const [matrix, runtimeSnapshot] = await Promise.all([
        opts.capabilityMatrixResolver?.({ requestContext, includeDisabled: false }) ??
          buildGatewayCapabilityMatrix({
            ...(opts.providerRegistry ? { manifests: opts.providerRegistry.manifests } : {}),
          }),
        opts.projectRuntimeResolver?.({
          requestContext,
          request,
          path: '/chat/completions',
        }) ?? null,
      ]);
      const features = requirement.features ?? [];
      const manifest = buildGatewayModelSelectionManifest({
        catalog: addCustomProvidersToCatalog(
          buildGatewayProviderCatalog({ providerRegistry: opts.providerRegistry }),
          runtimeSnapshot?.targets ?? [],
        ),
        matrix,
        runtimeSnapshot,
        endpoint: 'chat-completions',
        features,
      });
      const option = manifest.options.find(
        (candidate) => candidate.value.toLowerCase() === model.toLowerCase(),
      );
      if (option?.status === 'ready') {
        return { status: 'ready', model: option.value, reason: null };
      }
      if (model.toLowerCase() === 'auto') {
        return setupRequired(
          model,
          'Enable Auto Router and connect at least one compatible model.',
        );
      }
      return setupRequired(
        model,
        option?.disabledReason ?? 'Connect or configure the selected model.',
      );
    },
  };
}

function setupRequired(model: string, reason: string): DiagnosticModelReadiness {
  return { status: 'setup_required', model, reason };
}
