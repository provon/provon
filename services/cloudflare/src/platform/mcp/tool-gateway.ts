import { createProjectToolChecks } from '@provon/api/mcp/project-tool-checks';
import type { ToolCheckPolicySource } from '@provon/api/mcp/project-tool-checks';
import type { GatewayModelClient } from '@provon/api/host-adapters/gateway-model-client';
import type {
  McpToolGateway,
  McpToolCaller,
  McpToolInvocationScope,
  McpToolListFilter,
} from '@provon/api/mcp/tool-gateway';
import { toDomainPolicy, toDomainServer, toDomainTool } from '@provon/api/mcp/record-mapping';
import type { DrizzleMcpCatalogStore } from '@provon/meta-store/mcp/catalog-store';
import type { DrizzleMcpGatewaySettingsStore } from '@provon/meta-store/mcp/gateway-settings-store';
import type { DrizzleMcpPolicyStore } from '@provon/meta-store/mcp/policy-store';
import type { DrizzleMcpServerStore } from '@provon/meta-store/mcp/server-store';
import {
  evaluateMcpAccess,
  type McpAccessDecision,
  type McpDenyReason,
} from '@provon/mcp/policies';
import { mcpCredentialAuthHeader, mcpAuthStatusIsCallable } from '@provon/mcp/credentials';
import type {
  McpCallToolOutput,
  McpConnectionPool,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import type { McpGuardrail } from '@provon/mcp/guardrail';
import { serverCanProxy } from '@provon/mcp/servers';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import { toolIsInvocable, toolIsListable } from '@provon/mcp/tools';
import { MCP_ERROR_CODES, type McpOutcomeCategory } from '@provon/mcp/jsonrpc';
import type { HostedToolEntry, HostedToolRegistry } from '@provon/mcp/hosted';
import type { McpRuntimeStateClient, McpToolAuthorization } from './runtime-state.js';
import { createMcpRuntimeStateClient } from './runtime-state.js';
import type { McpSpan } from './otel.js';
import { startWorkerMcpSpan } from './otel.js';
import { callWorkerOpenApiTool } from './openapi-executor.js';

/** Default fixed-window rate limit per (principal, tool). */
const DEFAULT_RATE_WINDOW_MS = 60_000;
const DEFAULT_RATE_LIMIT = 120;
/** Isolate catalog cache cap (one cached tool list per project). */
const CATALOG_CACHE_CAP = 100;

export interface WorkerMcpToolGatewayOptions {
  readonly serverStore: DrizzleMcpServerStore;
  readonly catalogStore: DrizzleMcpCatalogStore;
  readonly policyStore: DrizzleMcpPolicyStore;
  readonly gatewaySettingsStore: DrizzleMcpGatewaySettingsStore;
  /** Worker fetch-based HTTP MCP pool. */
  readonly pool: McpConnectionPool;
  readonly hostedRegistry: HostedToolRegistry;
  readonly guardrail: McpGuardrail;
  readonly toolCheckSettings?: ToolCheckPolicySource;
  readonly toolCheckModelClient?: () => GatewayModelClient | undefined;
  /** Project-keyed DO client for authorization snapshots and rate limiting. */
  readonly runtimeState: McpRuntimeStateClient;
  readonly now?: () => number;
  /** Test-only: allow loopback upstream for OpenAPI federation. Default false. */
  readonly allowLoopback?: boolean;
  readonly rateWindowMs?: number;
  readonly rateLimit?: number;
}

function rpcFailure(code: number, message: string): McpCallToolOutput {
  return { content: [{ type: 'text', text: message }], isError: true, rpcErrorCode: code };
}

function principalKeyOf(caller: McpToolCaller): string {
  return `${caller.principal.kind}:${caller.principal.ref}`;
}

function compactDecision(decision: McpAccessDecision): McpToolAuthorization {
  if (decision.outcome === 'deny') {
    return { outcome: 'deny', reason: decision.reason as McpDenyReason };
  }
  return decision.toolScope === 'all'
    ? { outcome: 'allow', allTools: true, toolNames: [] }
    : { outcome: 'allow', allTools: false, toolNames: [...decision.toolScope] };
}

function expandDecision(authorization: McpToolAuthorization): McpAccessDecision {
  if (authorization.outcome === 'deny') {
    return { outcome: 'deny', reason: authorization.reason, matchedPolicyIds: [] };
  }
  return {
    outcome: 'allow',
    serverScope: 'all',
    toolScope: authorization.allTools ? 'all' : authorization.toolNames,
    matchedPolicyIds: [],
  };
}

type FederatedToolRow = NonNullable<Awaited<ReturnType<DrizzleMcpCatalogStore['getToolByName']>>>;

/**
 * Structural tool resolution shared by registration and invocation. It answers
 * only "does an invocable tool with this name exist"; authorization, rate and
 * the guardrail are enforced in invokeTool so the SDK can surface their precise
 * JSON-RPC failures through the tool callback.
 */
type ResolvedTool =
  | { kind: 'hosted'; tool: McpToolRecord; entry: HostedToolEntry }
  | { kind: 'upstream'; tool: McpToolRecord; row: FederatedToolRow };

type Revisions = Awaited<ReturnType<DrizzleMcpPolicyStore['getRevisions']>>;

/** Upstream target resolved lazily once per tool call, memoized in the scope. */
type UpstreamTarget =
  | {
      ok: true;
      server: McpServerRecord;
      upstreamAuth: McpUpstreamCredential;
      openApi: { httpMethod: string; httpPath: string } | null;
    }
  | { ok: false; output: McpCallToolOutput };

interface ProjectCatalogCacheEntry {
  catalogVersion: number;
  tools: McpToolRecord[];
}

/**
 * The Cloudflare Worker ingress tool gateway.
 *
 * Per-request state lives in {@link WorkerMcpToolInvocation}: settings, the
 * policy/catalog revision and every structural/tool resolution are read once
 * per request. State that must outlive the isolate uses the right seam:
 *   - the per-principal authorization snapshot and fixed-window rate bucket
 *     live in the project-keyed Durable Object, read together in one DO round
 *     trip on tools/call;
 *   - the project catalog tool list is cached in the isolate keyed by catalog
 *     version (the control plane bumps that counter atomically with every
 *     catalog write);
 *   - outbound credentials are unsealed from D1 on the call path only;
 *   - hosted tools run in-edge, OpenAPI tools go through a guarded `fetch`,
 *     HTTP federation goes through the Worker fetch-based pool.
 */
export class WorkerMcpToolGateway implements McpToolGateway {
  private readonly now: () => number;
  private readonly rateWindowMs: number;
  private readonly rateLimit: number;
  private readonly catalogCache = new Map<string, ProjectCatalogCacheEntry>();

  constructor(private readonly options: WorkerMcpToolGatewayOptions) {
    this.now = options.now ?? Date.now;
    this.rateWindowMs = options.rateWindowMs ?? DEFAULT_RATE_WINDOW_MS;
    this.rateLimit = options.rateLimit ?? DEFAULT_RATE_LIMIT;
  }

  scope(caller: McpToolCaller): McpToolInvocationScope {
    return new WorkerMcpToolInvocation(this.options, caller, {
      now: this.now,
      rateWindowMs: this.rateWindowMs,
      rateLimit: this.rateLimit,
      catalog: this.catalogCache,
    });
  }
}

interface ScopeInfrastructure {
  now: () => number;
  rateWindowMs: number;
  rateLimit: number;
  catalog: Map<string, ProjectCatalogCacheEntry>;
}

class WorkerMcpToolInvocation implements McpToolInvocationScope {
  private enabledPromise: Promise<boolean> | undefined;
  private revisionsPromise: Promise<Revisions> | undefined;
  private readDecisionPromise: Promise<McpAccessDecision> | undefined;
  private readonly invokeAuthorizations = new Map<
    string,
    Promise<{ decision: McpAccessDecision; rateLimited: boolean; retryAfterMs: number }>
  >();
  private readonly resolvedTools = new Map<string, Promise<ResolvedTool | null>>();
  private readonly upstreamTargets = new Map<string, Promise<UpstreamTarget>>();

  constructor(
    private readonly options: WorkerMcpToolGatewayOptions,
    private readonly caller: McpToolCaller,
    private readonly infra: ScopeInfrastructure,
  ) {
    this.guardrail = options.toolCheckSettings
      ? createProjectToolChecks({
          caller,
          payloadChecks: options.guardrail,
          settings: options.toolCheckSettings,
          modelClient: options.toolCheckModelClient?.(),
        })
      : options.guardrail;
  }
  private readonly guardrail: McpGuardrail;

  isEnabled(): Promise<boolean> {
    this.enabledPromise ??= this.options.gatewaySettingsStore
      .getSettings(this.caller.projectId)
      .then((settings) => settings?.enabled ?? true);
    return this.enabledPromise;
  }

  async listTools(filter?: McpToolListFilter): Promise<McpToolRecord[]> {
    if (!(await this.isEnabled())) return [];
    const decision = await this.readAuthorization();
    const { catalogVersion } = await this.revisions();
    const hostedEntries = this.options.hostedRegistry.list();
    const hostedNames = new Set(hostedEntries.map((entry) => entry.name));
    const defaultToolNames = new Set(
      hostedEntries.filter((entry) => entry.defaultAllow).map((entry) => entry.name),
    );

    if (filter?.kind === 'hosted') {
      const tools = hostedEntries
        .filter((entry) => filter.names.has(entry.name))
        .map((entry) => this.hostedToolRecord(entry, catalogVersion));
      return filterByDecision(tools, decision, defaultToolNames);
    }

    const serverId = filter?.kind === 'federationServer' ? filter.serverId : undefined;
    let tools: McpToolRecord[];
    if (serverId) {
      const rows = await this.options.catalogStore.listTools({
        organizationId: this.caller.organizationId,
        projectId: this.caller.projectId,
        serverId,
      });
      const callableServers = await this.options.serverStore.listCallableServerIds({
        organizationId: this.caller.organizationId,
        projectId: this.caller.projectId,
        serverIds: [serverId],
      });
      tools = rows
        .filter((row) => toolIsListable(row.publishState) && callableServers.has(row.serverId))
        .map((row) => toDomainTool(row));
    } else {
      const cached = await this.projectCatalog(catalogVersion);
      const callableServers = await this.options.serverStore.listCallableServerIds({
        organizationId: this.caller.organizationId,
        projectId: this.caller.projectId,
        serverIds: [
          ...new Set(cached.map((tool) => tool.serverId).filter((id): id is string => id !== null)),
        ],
      });
      tools = cached.filter(
        (tool) =>
          tool.serverId !== null &&
          !hostedNames.has(tool.normalizedToolName) &&
          callableServers.has(tool.serverId) &&
          toolIsListable(tool.publishState),
      );
      for (const entry of hostedEntries) tools.push(this.hostedToolRecord(entry, catalogVersion));
    }
    return filterByDecision(tools, decision, defaultToolNames);
  }

  async describeTool(toolName: string): Promise<McpToolRecord | null> {
    if (!(await this.isEnabled())) return null;
    const resolved = await this.resolveTool(toolName);
    return resolved?.tool ?? null;
  }

  async invokeTool(toolName: string, args: unknown): Promise<McpCallToolOutput> {
    if (!(await this.isEnabled())) {
      return rpcFailure(
        MCP_ERROR_CODES.GATEWAY_PAUSED,
        `The MCP tool gateway is paused; '${toolName}' is not available.`,
      );
    }
    const resolved = await this.resolveTool(toolName);
    if (!resolved) {
      return rpcFailure(MCP_ERROR_CODES.METHOD_NOT_FOUND, `Tool '${toolName}' is not available.`);
    }

    const { policyVersion, catalogVersion } = await this.revisions();
    const span = startWorkerMcpSpan({
      method: 'tools/call',
      toolName,
      principalKind: this.caller.principal.kind,
      principalRef: this.caller.principal.ref,
      projectId: this.caller.projectId,
      policyVersion,
      catalogVersion,
      outcome: 'ok',
    });
    const fail = (
      code: number,
      message: string,
      outcome: McpOutcomeCategory,
    ): McpCallToolOutput => {
      span.end({ outcome });
      return rpcFailure(code, message);
    };

    // The rate bucket and the invoke-scoped authorization are one DO trip.
    const { decision, rateLimited, retryAfterMs } = await this.authorizeInvocation(toolName);
    if (rateLimited) {
      return fail(
        MCP_ERROR_CODES.RATE_LIMITED,
        `Rate limit exceeded; retry after ${retryAfterMs}ms.`,
        'rate_limited',
      );
    }
    const defaultAllowed =
      resolved.kind === 'hosted' &&
      resolved.entry.defaultAllow &&
      decision.outcome === 'deny' &&
      decision.reason === 'no_matching_policy';
    if (decision.outcome !== 'allow' && !defaultAllowed) {
      return fail(
        MCP_ERROR_CODES.PERMISSION_DENIED,
        `Not authorized to invoke '${toolName}'.`,
        'permission_denied',
      );
    }

    const scanInput = await this.guardrail.scanInput(resolved.tool, args);
    span.addEvents(scanInput.events ?? []);
    if (!scanInput.allowed) {
      return fail(
        MCP_ERROR_CODES.PERMISSION_DENIED,
        scanInput.reason ?? 'Tool arguments were rejected by the guardrail.',
        'permission_denied',
      );
    }

    if (resolved.kind === 'hosted') {
      try {
        const result = await resolved.entry.execute(args, {
          projectId: this.caller.projectId,
          organizationId: this.caller.organizationId,
          principal: this.caller.principal,
        });
        return this.finishWithOutputScan(span, result, resolved.tool);
      } catch (error) {
        span.end({ outcome: 'internal' });
        return rpcFailure(
          MCP_ERROR_CODES.INTERNAL_ERROR,
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    const target = await this.upstreamTarget(toolName);
    if (!target.ok) {
      span.end({ outcome: 'upstream_error' });
      return target.output;
    }
    const { server, upstreamAuth, openApi } = target;
    const upstream = openApi
      ? await callWorkerOpenApiTool(
          server,
          upstreamAuth,
          openApi.httpMethod,
          openApi.httpPath,
          args,
          { allowLoopback: this.options.allowLoopback ?? false },
        )
      : await this.options.pool.callTool(server, upstreamAuth, toolName, args);
    return this.finishWithOutputScan(span, upstream, resolved.tool);
  }

  // -- internals -----------------------------------------------------------

  private revisions(): Promise<Revisions> {
    this.revisionsPromise ??= this.options.policyStore.getRevisions(this.caller.projectId);
    return this.revisionsPromise;
  }

  /** Project catalog tools cached in the isolate by the catalog version. */
  private async projectCatalog(catalogVersion: number): Promise<McpToolRecord[]> {
    const cache = this.infra.catalog;
    const hit = cache.get(this.caller.projectId);
    if (hit && hit.catalogVersion === catalogVersion) return hit.tools;
    const rows = await this.options.catalogStore.listTools({
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
    });
    const tools = rows.map((row) => toDomainTool(row));
    cache.set(this.caller.projectId, { catalogVersion, tools });
    if (cache.size > CATALOG_CACHE_CAP) cache.delete(cache.keys().next().value as string);
    return tools;
  }

  /** tools/list authorization: snapshot read, falling back to D1 adjudication. */
  private readAuthorization(): Promise<McpAccessDecision> {
    this.readDecisionPromise ??= (async () => {
      const { policyVersion } = await this.revisions();
      const scope = { kind: 'read' } as const;
      const cached = await this.options.runtimeState.readDecision({
        projectId: this.caller.projectId,
        principalKey: principalKeyOf(this.caller),
        policyVersion,
        scope,
      });
      return cached !== null
        ? expandDecision(cached)
        : this.adjudicateAndAdopt(policyVersion, scope);
    })();
    return this.readDecisionPromise;
  }

  /**
   * tools/call authorization: the rate bucket and the cached decision are read
   * atomically in one DO transaction. A stale/missing snapshot adjudicates from
   * D1 and adopts the fresh decision.
   */
  private authorizeInvocation(
    toolName: string,
  ): Promise<{ decision: McpAccessDecision; rateLimited: boolean; retryAfterMs: number }> {
    const existing = this.invokeAuthorizations.get(toolName);
    if (existing) return existing;
    const pending = this.resolveAuthorizedInvocation(toolName);
    this.invokeAuthorizations.set(toolName, pending);
    return pending;
  }

  private async resolveAuthorizedInvocation(
    toolName: string,
  ): Promise<{ decision: McpAccessDecision; rateLimited: boolean; retryAfterMs: number }> {
    const { policyVersion } = await this.revisions();
    const scope = { kind: 'invoke', toolName } as const;
    const { decision: cached, rate } = await this.options.runtimeState.consumeRateAndReadDecision({
      projectId: this.caller.projectId,
      principalKey: principalKeyOf(this.caller),
      policyVersion,
      scope,
      rate: {
        key: `${principalKeyOf(this.caller)}:${toolName}`,
        nowMs: this.infra.now(),
        windowMs: this.infra.rateWindowMs,
        limit: this.infra.rateLimit,
      },
    });
    return {
      decision:
        cached !== null
          ? expandDecision(cached)
          : await this.adjudicateAndAdopt(policyVersion, scope),
      rateLimited: !rate.allowed,
      retryAfterMs: rate.retryAfterMs,
    };
  }

  /**
   * Adjudicate the principal's policies from D1 and adopt the compact decision
   * in the DO snapshot for subsequent requests against the same revision.
   */
  private async adjudicateAndAdopt(
    policyVersion: number,
    scope: { kind: 'read' } | { kind: 'invoke'; toolName: string },
  ): Promise<McpAccessDecision> {
    const records = await this.options.policyStore.listPolicies({
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
      principalKind: this.caller.principal.kind,
      principalRef: this.caller.principal.ref,
    });
    const decision = evaluateMcpAccess(records.map(toDomainPolicy), {
      principal: this.caller.principal,
      serverIds: null,
      toolNames: scope.kind === 'invoke' ? [scope.toolName] : null,
      action: scope.kind,
    });
    await this.options.runtimeState.adoptDecision({
      projectId: this.caller.projectId,
      principalKey: principalKeyOf(this.caller),
      policyVersion,
      scope,
      authorization: compactDecision(decision),
      nowMs: this.infra.now(),
    });
    return decision;
  }

  private hostedToolRecord(entry: HostedToolEntry, catalogVersion: number): McpToolRecord {
    return {
      id: `hosted:${entry.name}`,
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
      serverId: null,
      source: 'hosted',
      normalizedToolName: entry.name,
      title: entry.title,
      description: entry.description,
      inputSchema: entry.inputSchema,
      publishState: 'published',
      catalogVersion,
      lastSyncedAt: null,
    };
  }

  private resolveTool(toolName: string): Promise<ResolvedTool | null> {
    const existing = this.resolvedTools.get(toolName);
    if (existing) return existing;
    const resolved = this.findTool(toolName);
    this.resolvedTools.set(toolName, resolved);
    return resolved;
  }

  private async findTool(toolName: string): Promise<ResolvedTool | null> {
    const hostedEntry = this.options.hostedRegistry.get(toolName);
    if (hostedEntry) {
      const { catalogVersion } = await this.revisions();
      return {
        kind: 'hosted',
        tool: this.hostedToolRecord(hostedEntry, catalogVersion),
        entry: hostedEntry,
      };
    }
    const row = await this.options.catalogStore.getToolByName({
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
      normalizedToolName: toolName,
    });
    if (!row || !toolIsInvocable(row.publishState)) return null;
    return { kind: 'upstream', tool: toDomainTool(row), row };
  }

  private upstreamTarget(toolName: string): Promise<UpstreamTarget> {
    const existing = this.upstreamTargets.get(toolName);
    if (existing) return existing;
    const target = this.resolveUpstreamTarget(toolName);
    this.upstreamTargets.set(toolName, target);
    return target;
  }

  private async resolveUpstreamTarget(toolName: string): Promise<UpstreamTarget> {
    const resolved = await this.resolveTool(toolName);
    if (!resolved || resolved.kind !== 'upstream') {
      return {
        ok: false,
        output: rpcFailure(
          MCP_ERROR_CODES.METHOD_NOT_FOUND,
          `Tool '${toolName}' is not available.`,
        ),
      };
    }
    const { row } = resolved;
    const reject = (code: number, message: string): UpstreamTarget => ({
      ok: false,
      output: rpcFailure(code, message),
    });

    const serverRow = await this.options.serverStore.getServer({
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
      serverId: row.serverId,
    });
    if (!serverCanProxy(serverRow)) {
      return reject(
        MCP_ERROR_CODES.UPSTREAM_FAILURE,
        `Upstream server '${serverRow.displayName}' is not configured for proxying.`,
      );
    }
    if (!mcpAuthStatusIsCallable(serverRow.authStatus)) {
      return reject(
        MCP_ERROR_CODES.PERMISSION_DENIED,
        `Tool '${toolName}' is unavailable: its server has no active credential.`,
      );
    }

    const server = toDomainServer(serverRow);
    const unsealed = await this.options.serverStore.unsealActiveCredential({
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
      serverId: row.serverId,
    });
    // An `active` axis claims a trusted identity; if no enabled primary unseals
    // right now (e.g. the primary was paused) fail closed rather than making an
    // anonymous call. Anonymous upstream calls belong to `not_required` only.
    if (!unsealed && serverRow.authStatus === 'active') {
      return reject(
        MCP_ERROR_CODES.PERMISSION_DENIED,
        `Tool '${toolName}' is unavailable: its server has no active credential.`,
      );
    }
    const upstreamAuth: McpUpstreamCredential = unsealed
      ? (() => {
          const header = mcpCredentialAuthHeader(unsealed.authMethod, unsealed.secret);
          return {
            headerName: header.name,
            headerValue: header.value,
            credentialIdentity: `${unsealed.credentialId}:${unsealed.secretVersion}`,
          };
        })()
      : null;

    return {
      ok: true,
      server,
      upstreamAuth,
      openApi:
        server.sourceKind === 'openapi'
          ? { httpMethod: row.httpMethod ?? 'GET', httpPath: row.httpPath ?? '/' }
          : null,
    };
  }

  private async finishWithOutputScan(
    span: McpSpan,
    result: McpCallToolOutput,
    tool: McpToolRecord,
  ): Promise<McpCallToolOutput> {
    const scanOutput = await this.guardrail.scanOutput(result, tool);
    span.addEvents(scanOutput.events ?? []);
    if (!scanOutput.allowed) {
      span.end({ outcome: 'permission_denied' });
      return {
        content: [
          { type: 'text', text: scanOutput.reason ?? 'Tool output was rejected by the guardrail.' },
        ],
        structuredContent: undefined,
        isError: true,
        rpcErrorCode: result.rpcErrorCode,
      };
    }
    span.end({ outcome: result.isError ? 'upstream_error' : 'ok' });
    return result;
  }
}

function filterByDecision(
  tools: McpToolRecord[],
  decision: McpAccessDecision,
  defaultToolNames: ReadonlySet<string>,
): McpToolRecord[] {
  if (decision.outcome !== 'allow') {
    if (decision.reason !== 'no_matching_policy') return [];
    return tools.filter((tool) => defaultToolNames.has(tool.normalizedToolName));
  }
  if (decision.toolScope === 'all') return tools;
  const allowed = new Set(decision.toolScope);
  return tools.filter(
    (tool) => allowed.has(tool.normalizedToolName) || defaultToolNames.has(tool.normalizedToolName),
  );
}

export function createWorkerMcpToolGateway(options: WorkerMcpToolGatewayOptions): McpToolGateway {
  return new WorkerMcpToolGateway(options);
}

export { createMcpRuntimeStateClient };
