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
  type McpAccessRequest,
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
import type { McpSpan } from './otel.js';
import { startMcpSpan } from './otel.js';
import { FixedWindowRateLimiter } from './limits.js';
import { callOpenApiTool } from './openapi-federation.js';
import { assertAllowedMcpServer, type McpOutboundUrlPolicy } from '@provon/mcp/outbound-url';

/**
 * The Node ingress tool gateway. This is the only place the HTTP route adapter
 * (the MCP streamable-HTTP routes in `@provon/api`) reaches for runtime
 * behavior. All per-request state lives in the {@link NodeMcpToolInvocation}
 * scope: settings, revision counters, the access decision and per-tool
 * resolution are read once and reused between tool registration and
 * invocation. The Cloudflare Worker mirrors this shape with its own state
 * seams (D1, the runtime-state Durable Object).
 */

export interface NodeMcpToolGatewayOptions {
  readonly serverStore: DrizzleMcpServerStore;
  readonly catalogStore: DrizzleMcpCatalogStore;
  readonly policyStore: DrizzleMcpPolicyStore;
  readonly gatewaySettingsStore: DrizzleMcpGatewaySettingsStore;
  readonly pool: McpConnectionPool;
  readonly hostedRegistry: HostedToolRegistry;
  readonly guardrail: McpGuardrail;
  readonly toolCheckSettings?: ToolCheckPolicySource;
  readonly toolCheckModelClient?: () => GatewayModelClient | undefined;
  readonly outboundUrlPolicy?: McpOutboundUrlPolicy;
  /** Test-only: allow loopback upstream for OpenAPI federation. Default false. */
  readonly allowLoopback?: boolean;
  /**
   * Max hosted-tool calls per minute per (project, principal, tool). Gates the
   * in-process hosted registry only; federated outbound calls have their own
   * pool-level limiter. Default 60/min.
   */
  readonly hostedRpm?: number;
  readonly now?: () => number;
}

function rpcFailure(code: number, message: string): McpCallToolOutput {
  return { content: [{ type: 'text', text: message }], isError: true, rpcErrorCode: code };
}

/**
 * Structural tool resolution shared by registration and invocation. It answers
 * only "does an invocable tool with this name exist"; authorization, rate and
 * the guardrail are enforced in {@link NodeMcpToolInvocation.invokeTool} so the
 * SDK can surface their precise JSON-RPC failures through the tool callback.
 */
type FederatedToolRow = NonNullable<Awaited<ReturnType<DrizzleMcpCatalogStore['getToolByName']>>>;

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

export class NodeMcpToolGateway implements McpToolGateway {
  private readonly hostedRateLimiter: FixedWindowRateLimiter;
  private readonly now: () => number;

  constructor(private readonly options: NodeMcpToolGatewayOptions) {
    this.hostedRateLimiter = new FixedWindowRateLimiter(60_000, options.hostedRpm ?? 60);
    this.now = options.now ?? Date.now;
  }

  scope(caller: McpToolCaller): McpToolInvocationScope {
    return new NodeMcpToolInvocation(this.options, this.hostedRateLimiter, caller, this.now);
  }
}

class NodeMcpToolInvocation implements McpToolInvocationScope {
  private enabledPromise: Promise<boolean> | undefined;
  private revisionsPromise: Promise<Revisions> | undefined;
  private readonly decisionPromises = new Map<string, Promise<McpAccessDecision>>();
  private readonly resolvedTools = new Map<string, Promise<ResolvedTool | null>>();
  private readonly upstreamTargets = new Map<string, Promise<UpstreamTarget>>();

  constructor(
    private readonly options: NodeMcpToolGatewayOptions,
    private readonly hostedRateLimiter: FixedWindowRateLimiter,
    private readonly caller: McpToolCaller,
    private readonly now: () => number,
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
    const decision = await this.accessDecision('read', null);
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
    const rows = await this.options.catalogStore.listTools({
      organizationId: this.caller.organizationId,
      projectId: this.caller.projectId,
      ...(serverId ? { serverId } : {}),
    });
    const callableServers = serverId
      ? await this.singleServerCallability(serverId)
      : await this.options.serverStore.listCallableServerIds({
          organizationId: this.caller.organizationId,
          projectId: this.caller.projectId,
          serverIds: [
            ...new Set(rows.map((row) => row.serverId).filter((id): id is string => id !== null)),
          ],
        });

    const tools = rows
      .filter(
        (row) =>
          row.serverId !== null &&
          // A hosted tool permanently owns its project-wide name; a federated
          // row colliding with one is hidden rather than duplicated.
          !hostedNames.has(row.normalizedToolName) &&
          callableServers.has(row.serverId),
      )
      .filter((row) => toolIsListable(row.publishState))
      .map((row) => toDomainTool(row));

    // The project-wide read also advertises hosted tools; an ingress request
    // for one federation server never mixes hosted tools in.
    if (!serverId) {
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
    const span = startMcpSpan({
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

    const decision = await this.accessDecision('invoke', [toolName]);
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

    if (resolved.kind === 'hosted') {
      const rate = this.hostedRateLimiter.check(
        `${this.caller.projectId}:${this.caller.principal.kind}:${this.caller.principal.ref}:${toolName}`,
        this.now(),
      );
      if (!rate.allowed) {
        return fail(
          MCP_ERROR_CODES.RATE_LIMITED,
          `Rate limit exceeded for hosted tool '${toolName}'.`,
          'rate_limited',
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

    const scanInput = await this.guardrail.scanInput(resolved.tool, args);
    span.addEvents(scanInput.events ?? []);
    if (!scanInput.allowed) {
      return fail(
        MCP_ERROR_CODES.PERMISSION_DENIED,
        scanInput.reason ?? 'Tool arguments were rejected by the guardrail.',
        'permission_denied',
      );
    }

    const target = await this.upstreamTarget(toolName);
    if (!target.ok) {
      span.end({ outcome: 'permission_denied' });
      return target.output;
    }
    const { server, upstreamAuth, openApi } = target;
    const upstream = openApi
      ? await callOpenApiTool(server, upstreamAuth, openApi.httpMethod, openApi.httpPath, args, {
          ...this.options.outboundUrlPolicy,
          allowLoopback: this.options.allowLoopback ?? false,
        })
      : await this.options.pool.callTool(server, upstreamAuth, toolName, args);
    return this.finishWithOutputScan(span, upstream, resolved.tool);
  }

  // -- internals -----------------------------------------------------------

  private revisions(): Promise<Revisions> {
    this.revisionsPromise ??= this.options.policyStore.getRevisions(this.caller.projectId);
    return this.revisionsPromise;
  }

  private accessDecision(
    action: McpAccessRequest['action'],
    toolNames: string[] | null,
  ): Promise<McpAccessDecision> {
    const key = `${action}:${toolNames === null ? '*' : [...toolNames].sort().join(',')}`;
    const existing = this.decisionPromises.get(key);
    if (existing) return existing;
    const decision = this.options.policyStore
      .listPolicies({
        organizationId: this.caller.organizationId,
        projectId: this.caller.projectId,
        principalKind: this.caller.principal.kind,
        principalRef: this.caller.principal.ref,
      })
      .then((records) =>
        evaluateMcpAccess(records.map(toDomainPolicy), {
          principal: this.caller.principal,
          serverIds: null,
          toolNames,
          action,
        }),
      );
    this.decisionPromises.set(key, decision);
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

  /**
   * Callability projection for the single federated server an ingress request
   * addresses: one server read and one credential read in parallel.
   */
  private async singleServerCallability(serverId: string): Promise<ReadonlySet<string>> {
    const [server, credentials] = await Promise.all([
      this.options.serverStore.getServer({
        organizationId: this.caller.organizationId,
        projectId: this.caller.projectId,
        serverId,
      }),
      this.options.serverStore.listCredentials({
        organizationId: this.caller.organizationId,
        projectId: this.caller.projectId,
        serverId,
        includeDisabled: true,
      }),
    ]);
    const callable =
      mcpAuthStatusIsCallable(server.authStatus) &&
      (server.authStatus !== 'active' ||
        credentials.some((credential) => credential.role === 'primary' && credential.enabled));
    return new Set(callable ? [serverId] : []);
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
    if (!mcpAuthStatusIsCallable(serverRow.authStatus)) {
      return reject(
        MCP_ERROR_CODES.PERMISSION_DENIED,
        `Tool '${toolName}' is unavailable: its server has no active credential.`,
      );
    }
    if (!serverCanProxy(serverRow)) {
      return reject(
        MCP_ERROR_CODES.UPSTREAM_FAILURE,
        `Upstream server '${serverRow.displayName}' is not configured for proxying.`,
      );
    }
    const server = toDomainServer(serverRow);
    try {
      await assertAllowedMcpServer(server, {
        ...this.options.outboundUrlPolicy,
        allowLoopback: this.options.allowLoopback ?? false,
      });
    } catch {
      return reject(MCP_ERROR_CODES.PERMISSION_DENIED, 'Upstream target is blocked.');
    }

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

export function createNodeMcpToolGateway(options: NodeMcpToolGatewayOptions): McpToolGateway {
  return new NodeMcpToolGateway(options);
}
