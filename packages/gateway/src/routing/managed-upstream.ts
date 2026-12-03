import { createGatewaySnapshotUpstreamResolver } from './targets.js';
import { createGatewaySnapshotRoutingResolver } from './project.js';
import { extractRequestMetadata } from '../request/metadata.js';
import type {
  GatewayUpstreamResolver,
  GatewayProjectRuntimeSnapshot,
  GatewayResolveInput,
} from './types.js';
import type { GatewayRoutingResolver, GatewayRoutingResolverInput } from './resolve.js';
import type { ManagedProviderProject } from './managed-project.js';
import { isManagedModelReference } from './managed-project.js';

/**
 * The managed project is operator-owned but the snapshot resolver only serves
 * snapshots matching the caller's identity. Per call we rebrand only the
 * identity fields; targets/policies are shared immutable configuration.
 */
function scopeToCaller(
  project: ManagedProviderProject,
  organizationId: string,
  projectId: string,
): GatewayProjectRuntimeSnapshot {
  return { ...project.snapshot, organizationId, projectId };
}

/**
 * Routing for managed `provon/*` references: resolve entirely from the static
 * managed project policy chain. Returns null for other
 * references so ordinary BYOK routing is untouched; an empty list fails closed
 * when the managed project exists but does not serve the model.
 */
export function createManagedProviderRoutingResolver(
  project: ManagedProviderProject,
): GatewayRoutingResolver {
  const snapshotRouting = createGatewaySnapshotRoutingResolver();
  return (input: GatewayRoutingResolverInput) => {
    if (!isManagedModelReference(input.reference.raw)) return null;
    if (!project.snapshot.enabled) return [];
    return (
      snapshotRouting({
        ...input,
        runtimeSnapshot: scopeToCaller(
          project,
          input.requestContext.organizationId,
          input.requestContext.projectId,
        ),
      }) ?? []
    );
  };
}

/**
 * Upstreams for the routes the managed routing resolver returned. Each attempt
 * builder call targets one route (provider + targetId); the snapshot resolver
 * resolves that route's vendor credential and model binding.
 */
export function createManagedProviderUpstreamResolver(
  project: ManagedProviderProject,
): GatewayUpstreamResolver {
  const snapshotUpstream = createGatewaySnapshotUpstreamResolver({
    resolveCredential: ({ credential }) => project.resolveCredential(credential.secret),
  });
  return (input: GatewayResolveInput) => {
    const model =
      input.requestMetadata?.requestModel ??
      extractRequestMetadata(input.requestBodyText).requestModel ??
      undefined;
    if (!isManagedModelReference(model)) return null;
    if (!project.snapshot.enabled) return [];
    return snapshotUpstream({
      ...input,
      runtimeSnapshot: scopeToCaller(
        project,
        input.requestContext.organizationId,
        input.requestContext.projectId,
      ),
    });
  };
}
