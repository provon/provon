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
import type { GatewayModelSelectionManifest } from '@provon/gateway/catalog-view-types';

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
      const catalog = addCustomProvidersToCatalog(
        buildGatewayProviderCatalog({ providerRegistry: opts.providerRegistry }),
        runtimeSnapshot?.targets ?? [],
      );
      const manifest = buildGatewayModelSelectionManifest({
        catalog,
        matrix,
        runtimeSnapshot,
        endpoint: 'chat-completions',
        features,
      });
      const option = findModelOption(manifest, model);
      if (option?.status === 'ready') {
        return { status: 'ready', model: option.value, reason: null };
      }
      if (model.toLowerCase() === 'auto') {
        return setupRequired(
          model,
          'Enable Auto Router and connect at least one compatible model.',
        );
      }

      // A decision model answers /decisions instead of chat, so it can never
      // satisfy chat features such as json-mode. Check the decisions endpoint
      // before reporting the model as unavailable.
      const decisionSnapshot =
        (await opts.projectRuntimeResolver?.({
          requestContext,
          request: new Request('http://provon.internal/v1/decisions'),
          path: '/decisions',
        })) ?? null;
      const decisionManifest = buildGatewayModelSelectionManifest({
        catalog: addCustomProvidersToCatalog(
          buildGatewayProviderCatalog({ providerRegistry: opts.providerRegistry }),
          decisionSnapshot?.targets ?? [],
        ),
        matrix,
        runtimeSnapshot: decisionSnapshot,
        endpoint: 'decisions',
      });
      const decisionOption = findModelOption(decisionManifest, model);
      if (decisionOption?.status === 'ready') {
        return { status: 'ready', model: decisionOption.value, reason: null };
      }
      return setupRequired(
        model,
        option?.disabledReason ??
          decisionOption?.disabledReason ??
          'Connect or configure the selected model.',
      );
    },
  };
}

function findModelOption(
  manifest: GatewayModelSelectionManifest,
  model: string,
): GatewayModelSelectionManifest['options'][number] | undefined {
  return manifest.options.find(
    (candidate) => candidate.value.toLowerCase() === model.toLowerCase(),
  );
}

function setupRequired(model: string, reason: string): DiagnosticModelReadiness {
  return { status: 'setup_required', model, reason };
}
