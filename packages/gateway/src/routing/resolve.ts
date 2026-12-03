import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayAttempt } from '../attempt/types.js';
import type { GatewayUpstreamAuthType } from '../providers/types.js';
import {
  defaultGatewayProviderRegistry,
  type GatewayProviderRegistry,
} from '../providers/registry.js';
import {
  gatewayProviderSupportsRequirements,
  gatewayRequestCapabilityRequirements,
  type GatewayRequestCapabilityRequirements,
} from '../providers/capabilities.js';
import { parseModelReferences, type GatewayParsedRequest } from '../request/parse.js';
import type { GatewayModelReference } from '../request/types.js';
import type {
  GatewayProjectRuntimeSnapshot,
  GatewayRuntimeHints,
  GatewayUpstream,
  GatewayUpstreamResolver,
} from './types.js';

export interface GatewayRoutingResolverInput {
  requestContext: RequestContext;
  reference: GatewayModelReference;
  request: Request;
  requestBodyText: string;
  requirements: GatewayRequestCapabilityRequirements;
  path: string;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
}

/**
 * Resolves the ordered provider list for a single model reference. When the
 * resolver returns null, the builder falls back to model-based provider
 * inference. When it returns an empty list, no providers are tried for the
 * reference. The first provider in the list is the primary attempt; later
 * providers are tried as fallbacks when earlier providers fail.
 */
export interface GatewayRoutingTarget {
  provider: string;
  authType?: GatewayUpstreamAuthType;
  targetId?: string;
  gatewayModelId?: string | null;
  upstreamModelId?: string | null;
}

export type GatewayRoutingResolver = (
  input: GatewayRoutingResolverInput,
) =>
  | Promise<Array<string | GatewayRoutingTarget> | null | undefined>
  | Array<string | GatewayRoutingTarget>
  | null
  | undefined;

export interface ResolveGatewayRequestInput {
  requestContext: RequestContext;
  request: Request;
  requestBodyText: string;
  path: string;
  upstreamResolver: GatewayUpstreamResolver;
  routingResolver?: GatewayRoutingResolver;
  providerRegistry?: GatewayProviderRegistry;
  parsedRequest?: GatewayParsedRequest;
  requirements?: GatewayRequestCapabilityRequirements;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
  runtimeHints?: GatewayRuntimeHints;
}

export interface ResolveGatewayRequestResult {
  attempts: GatewayAttempt[];
  modelReferences: GatewayModelReference[];
}

export async function resolveGatewayRequest(
  input: ResolveGatewayRequestInput,
): Promise<ResolveGatewayRequestResult> {
  const builder = new GatewayAttemptBuilder(
    input.upstreamResolver,
    input.routingResolver,
    input.providerRegistry,
  );
  const modelReferences =
    input.parsedRequest?.modelReferences ??
    parseModelReferences(
      input.requestBodyText,
      undefined,
      input.request.url,
      input.providerRegistry,
    );
  const attempts = await builder.build({
    ...input,
    modelReferences,
    requirements: input.requirements ?? input.parsedRequest?.requirements,
  });
  return { attempts, modelReferences };
}

class GatewayAttemptBuilder {
  constructor(
    private readonly upstreamResolver: GatewayUpstreamResolver,
    private readonly routingResolver?: GatewayRoutingResolver,
    private readonly providerRegistry: GatewayProviderRegistry = defaultGatewayProviderRegistry,
  ) {}

  async build(input: {
    requestContext: RequestContext;
    request: Request;
    requestBodyText: string;
    path: string;
    modelReferences: GatewayModelReference[];
    parsedRequest?: GatewayParsedRequest;
    requirements?: GatewayRequestCapabilityRequirements;
    runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
    runtimeHints?: GatewayRuntimeHints;
  }): Promise<GatewayAttempt[]> {
    const attempts: GatewayAttempt[] = [];
    const baseRequirements = this.requirementsFor(input);

    for (const reference of input.modelReferences) {
      const providers = await this.providersForReference(reference, input, baseRequirements);
      let providerIndex = 0;
      for (const target of providers) {
        const provider = target.provider;
        const targetGatewayModel = target.gatewayModelId ?? reference.model ?? null;
        // The body is forwarded exactly as received. `requirements.model` is what
        // tells a resolver which model it is resolving for, so rewriting the body
        // per candidate would cost a full `JSON.stringify` of the request —
        // milliseconds each on agent-sized bodies, for every candidate considered
        // — to produce a string differing only in a field no resolver reads. The
        // upstream request gets its model substituted later, once an attempt is
        // actually prepared for the provider that won.
        const upstream = await this.upstreamResolver({
          requestContext: input.requestContext,
          provider,
          ...(target.authType ? { authType: target.authType } : {}),
          ...(target.targetId ? { targetId: target.targetId } : {}),
          path: input.path,
          request: input.request,
          requestBodyText: input.requestBodyText,
          ...(input.parsedRequest ? { requestBody: input.parsedRequest.body } : {}),
          ...(input.parsedRequest ? { requestMetadata: input.parsedRequest.metadata } : {}),
          requirements: requirementsWithModel(baseRequirements, targetGatewayModel),
          ...(input.runtimeSnapshot ? { runtimeSnapshot: input.runtimeSnapshot } : {}),
          ...(input.runtimeHints ? { runtimeHints: input.runtimeHints } : {}),
        });
        for (const resolvedUpstream of normalizeResolvedUpstreams(upstream)) {
          if (target.authType && resolvedUpstream.authType !== target.authType) continue;
          const gatewayModel =
            resolvedUpstream.modelBinding?.gatewayModelId ?? targetGatewayModel ?? null;
          const upstreamModel =
            target.upstreamModelId ??
            resolvedUpstream.upstreamModelId ??
            resolvedUpstream.modelBinding?.upstreamModelId ??
            gatewayModel ??
            null;
          attempts.push({
            index: 0,
            source: reference.raw
              ? `${reference.raw}/${provider}/${resolvedUpstream.authType}`
              : `${provider}/${resolvedUpstream.authType}`,
            authType: resolvedUpstream.authType,
            provider,
            upstream: resolvedUpstream,
            requestedModel: reference.raw || reference.model || null,
            gatewayModel,
            upstreamModel,
            path: input.path,
            priority: this.priorityFor({
              reference,
              provider,
              providerIndex,
              upstream: resolvedUpstream,
            }),
            circuitKey: [
              resolvedUpstream.authType,
              provider,
              resolvedUpstream.baseUrl ?? '',
              upstreamModel ?? '',
              resolvedUpstream.targetId ?? '',
              resolvedUpstream.credential?.id ?? '',
            ].join(':'),
          });
        }
        providerIndex += 1;
      }
    }

    // `index` is execution order, not construction order: the candidate list is
    // built per provider and then reordered by priority, so assign indices only
    // after the sort. Telemetry, span ids and client-visible attempt summaries
    // all key off this value.
    return attempts
      .sort((a, b) => a.priority - b.priority)
      .map((attempt, index) => ({ ...attempt, index }));
  }

  /**
   * The request's capability requirements, derived once per request. Deriving
   * these parses the body, so callers that already parsed it pass theirs in.
   */
  private requirementsFor(input: {
    path: string;
    requestBodyText: string;
    parsedRequest?: GatewayParsedRequest;
    requirements?: GatewayRequestCapabilityRequirements;
  }): GatewayRequestCapabilityRequirements {
    return (
      input.requirements ??
      input.parsedRequest?.requirements ??
      gatewayRequestCapabilityRequirements({
        path: input.path,
        requestBodyText: input.requestBodyText,
      })
    );
  }

  private async providersForReference(
    reference: GatewayModelReference,
    input: {
      requestContext: RequestContext;
      request: Request;
      requestBodyText: string;
      path: string;
      parsedRequest?: GatewayParsedRequest;
      runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
    },
    requirements: GatewayRequestCapabilityRequirements,
  ): Promise<GatewayRoutingTarget[]> {
    if (this.routingResolver && this.shouldUseRoutingResolver(reference)) {
      const routed = await this.routingResolver({
        requestContext: input.requestContext,
        reference,
        request: input.request,
        requestBodyText: input.requestBodyText,
        requirements,
        path: input.path,
        ...(input.runtimeSnapshot ? { runtimeSnapshot: input.runtimeSnapshot } : {}),
      });
      if (routed != null)
        return routed
          .map((target) => this.normalizeRoutingTarget(target))
          .filter((target) => target.provider)
          .filter((target) => this.providerSupportsRequirements(target.provider, requirements));
    }
    return this.providerNamesForReference(reference)
      .filter((provider) => this.providerSupportsRequirements(provider, requirements))
      .map((provider) => ({ provider }));
  }

  private priorityFor(input: {
    reference: GatewayModelReference;
    provider: string;
    providerIndex: number;
    upstream: GatewayUpstream;
  }): number {
    const upstreamOffset = input.upstream.routingPriority ?? 0;
    if (this.routingResolver && this.shouldUseRoutingResolver(input.reference)) {
      // Routing tree drives provider order; preserve it directly so
      // load-balance rotation and fallback chains take effect.
      return input.reference.order * 1_000_000 + input.providerIndex * 1000 + upstreamOffset;
    }
    return (
      input.reference.order * 1000 + this.providerRegistry.priority(input.provider) + upstreamOffset
    );
  }

  /**
   * Unqualified models and operator-managed manifests use the deployment's
   * routing tree. User-configured providers without a managed manifest keep the
   * direct provider fallback so project routing cannot override explicit BYOK
   * selection.
   */
  private shouldUseRoutingResolver(reference: GatewayModelReference): boolean {
    if (!reference.provider) return true;
    return this.providerRegistry.manifest(reference.provider)?.managed === true;
  }

  private providerNamesForReference(reference: GatewayModelReference): string[] {
    if (reference.provider) return [this.providerRegistry.normalize(reference.provider)];
    return this.providerRegistry.inferProviders(reference.model);
  }

  private normalizeRoutingTarget(target: string | GatewayRoutingTarget): GatewayRoutingTarget {
    const source = typeof target === 'string' ? { provider: target } : target;
    return {
      provider: this.providerRegistry.normalize(source.provider),
      ...(source.authType ? { authType: source.authType } : {}),
      ...(typeof source.targetId === 'string' && source.targetId.trim()
        ? { targetId: source.targetId.trim() }
        : {}),
      ...(typeof source.gatewayModelId === 'string' && source.gatewayModelId.trim()
        ? { gatewayModelId: source.gatewayModelId.trim() }
        : {}),
      ...(typeof source.upstreamModelId === 'string' && source.upstreamModelId.trim()
        ? { upstreamModelId: source.upstreamModelId.trim() }
        : {}),
    };
  }

  private providerSupportsRequirements(
    provider: string,
    requirements: GatewayRequestCapabilityRequirements,
  ): boolean {
    const manifest = this.providerRegistry.manifest(provider);
    if (!manifest) return true;
    return gatewayProviderSupportsRequirements(manifest, requirements);
  }
}

function normalizeResolvedUpstreams(
  value: Awaited<ReturnType<GatewayUpstreamResolver>>,
): GatewayUpstream[] {
  if (!value) return [];
  return Array.isArray(value) ? value.filter(Boolean) : [value];
}

function requirementsWithModel(
  requirements: GatewayRequestCapabilityRequirements,
  model: string | null,
): GatewayRequestCapabilityRequirements {
  return model ? { ...requirements, model } : requirements;
}
