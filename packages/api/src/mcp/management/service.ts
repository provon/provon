import {
  openApiBaseUrl,
  openApiSpecTitle,
  openApiToMcpTools,
  parseOpenApiSpec,
  OpenApiSpecError,
} from '@provon/mcp/openapi';
import { mcpCredentialAuthHeader } from '@provon/mcp/credentials';
import type {
  McpConnectionPool,
  McpResolvedAuthHeader,
  McpUpstreamCredential,
} from '@provon/mcp/connection-pool';
import {
  assertAllowedMcpOutboundUrl,
  parseMcpOutboundUrl,
  McpUpstreamHostnameResolutionError,
} from '@provon/mcp/outbound-url';
import {
  catalogViewFromPersistedTool,
  hostedDescriptorToCatalogView,
  type McpCatalogToolView,
} from '@provon/mcp/catalog-view';
import { BUILT_IN_HOSTED_TOOL_DESCRIPTORS } from '@provon/mcp/hosted';
import { defaultMcpGatewaySettings, type McpGatewaySettings } from '@provon/mcp/gateway-settings';
import type { McpToolRecord } from '@provon/mcp/tools';
import type { ProjectOrganizationResolver } from '@provon/tenancy/workspace-store';
import type { McpStores } from '../mcp-stores.js';
import { toDomainPolicy, toDomainServer, toDomainTool } from '../record-mapping.js';
import { classifyMcpDiscoveryError } from '../discovery.js';
import type { McpDiscoveryClassification } from '../discovery.js';
import type { McpServerDiscoveryResult } from '../management-service.js';
import type {
  CreateMcpAccessPolicyInput,
  CreateMcpServerCredentialInput,
  CreateMcpServerInput,
  ImportOpenApiResult,
  McpCredentialAuditActor,
  McpManagementService,
  McpProjectCatalog,
  McpServerCredentialRecord,
  UpdateMcpServerInput,
} from '../management-service.js';

/**
 * Thrown by management operations that require the outbound connection pool
 * (upstream reachability test, federation catalog sync). The Worker runtime
 * builds this service without a pool and surfaces the error as a 501.
 */
export class McpFederationUnavailableError extends Error {
  constructor() {
    super('MCP federation operations require the Node runtime.');
    this.name = 'McpFederationUnavailableError';
  }
}

/**
 * The configured upstream target cannot be used: the URL is malformed, resolves
 * to a private address, or the hostname cannot be resolved. Always a
 * user-fixable input problem, so routes map it to 400.
 */
export class McpUpstreamTargetError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'McpUpstreamTargetError';
  }
}

/**
 * The OpenAPI import source could not be used: the URL was not downloadable,
 * the text was not parseable, or no server name could be derived. Always a
 * user-fixable input problem, so routes map it to 400.
 */
export class OpenApiImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenApiImportError';
  }
}

const MAX_OPENAPI_SPEC_BYTES = 10 * 1024 * 1024;
const MAX_OPENAPI_SPEC_REDIRECTS = 5;
const OPENAPI_SPEC_ACCEPT =
  'application/vnd.oai.openapi+json, application/json, application/yaml, text/yaml, text/plain, */*';

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * Download an OpenAPI spec from a user-supplied URL. Redirects are followed
 * manually so every hop passes the same SSRF policy as the original URL; the
 * body is capped to keep a malicious URL from exhausting memory.
 */
async function fetchOpenApiSpecText(
  specUrl: string,
  connectionPool: McpConnectionPool | undefined,
): Promise<string> {
  let target: string;
  try {
    target = parseMcpOutboundUrl(specUrl).toString();
  } catch (error) {
    throw new OpenApiImportError(errorMessage(error));
  }

  for (let hop = 0; ; hop += 1) {
    try {
      await assertAllowedMcpOutboundUrl(target, connectionPool?.outboundUrlPolicy);
    } catch (error) {
      throw new OpenApiImportError(errorMessage(error));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(target, {
        method: 'GET',
        headers: { Accept: OPENAPI_SPEC_ACCEPT },
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new OpenApiImportError('Timed out downloading the OpenAPI spec URL.');
      }
      throw new OpenApiImportError(
        `Could not download the OpenAPI spec URL: ${errorMessage(error)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location || hop >= MAX_OPENAPI_SPEC_REDIRECTS) {
        throw new OpenApiImportError(
          'The OpenAPI spec URL followed too many redirects or redirected without a Location header.',
        );
      }
      try {
        target = new URL(location, target).toString();
      } catch {
        throw new OpenApiImportError('The OpenAPI spec URL returned an invalid redirect location.');
      }
      continue;
    }

    if (!response.ok) {
      throw new OpenApiImportError(`The OpenAPI spec URL returned HTTP ${response.status}.`);
    }
    const text = await response.text();
    if (text.length > MAX_OPENAPI_SPEC_BYTES) {
      throw new OpenApiImportError('The OpenAPI spec exceeds the 10 MB size limit.');
    }
    return text;
  }
}

export interface CreateMcpManagementServiceOptions {
  readonly stores: McpStores;
  readonly projectOrganizations: ProjectOrganizationResolver;
  /** Node only; absent on the Worker. */
  readonly connectionPool?: McpConnectionPool;
  readonly now?: () => number;
}

function isNotFoundError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /MCP (server|tool|credential|access policy|access binding) was not found/.test(error.message)
  );
}

async function assertValidHttpTarget(
  baseUrl: string | null,
  connectionPool: McpConnectionPool | undefined,
): Promise<void> {
  if (!baseUrl) throw new Error('HTTP transport requires a base URL');
  await assertAllowedMcpOutboundUrl(baseUrl, connectionPool?.outboundUrlPolicy);
}

async function assertUserValidHttpTarget(
  baseUrl: string | null,
  connectionPool: McpConnectionPool | undefined,
): Promise<void> {
  try {
    await assertValidHttpTarget(baseUrl, connectionPool);
  } catch (error) {
    throw new McpUpstreamTargetError(
      error instanceof Error ? error.message : 'MCP upstream URL is invalid',
      { cause: error },
    );
  }
}

type ProbeClassification = 'ok' | 'network_error' | 'unauthorized' | 'forbidden' | 'unsupported';

/**
 * Pick the first side-effect-free GET/HEAD operation in an OpenAPI spec and probe
 * it with the resolved outbound header (anonymous when `upstreamAuth` is null).
 * A GET/HEAD is read-only, so this verifies reachability/credentials against the
 * real upstream without mutating anything. When the spec has no safe probe path
 * there is nothing to probe; the caller reports `unsupported` rather than claim
 * success. The 401/403/network split is what an operator needs to tell a bad
 * secret from a permission problem from a host that is down.
 */
async function probeOpenApiServerReachability(
  baseUrl: string,
  openapiSpec: Record<string, unknown> | null,
  upstreamAuth: McpUpstreamCredential,
): Promise<{ ok: boolean; classification: ProbeClassification; message: string | null }> {
  const paths = (openapiSpec && typeof openapiSpec.paths === 'object' && openapiSpec.paths) || {};
  for (const [httpPath, pathItem] of Object.entries(paths as Record<string, unknown>)) {
    if (!pathItem || typeof pathItem !== 'object') continue;
    const pathItemRecord = pathItem as Record<string, unknown>;
    // Prefer GET; fall back to HEAD (also side-effect-free). Mutating methods
    // are never probed.
    const probeMethod = pathItemRecord.get ? 'GET' : pathItemRecord.head ? 'HEAD' : null;
    if (!probeMethod) continue;
    let probeUrl: string;
    try {
      probeUrl = new URL(httpPath, baseUrl).toString();
    } catch {
      continue;
    }
    await assertAllowedMcpOutboundUrl(probeUrl);
    const headers: Record<string, string> = upstreamAuth
      ? { [upstreamAuth.headerName]: upstreamAuth.headerValue }
      : {};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(probeUrl, {
        method: probeMethod,
        headers,
        signal: controller.signal,
        redirect: 'manual',
      });
      if (response.status < 300) return { ok: true, classification: 'ok', message: null };
      if (response.status === 401)
        return {
          ok: false,
          classification: 'unauthorized',
          message: 'upstream rejected the credential (401)',
        };
      if (response.status === 403)
        return {
          ok: false,
          classification: 'forbidden',
          message: 'upstream forbids the credential (403)',
        };
      return {
        ok: false,
        classification: 'network_error',
        message: `upstream returned HTTP ${response.status}`,
      };
    } catch (error) {
      return {
        ok: false,
        classification: 'network_error',
        message: error instanceof Error ? error.message.slice(0, 240) : 'upstream unreachable',
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    ok: false,
    classification: 'unsupported',
    message: 'OpenAPI spec has no side-effect-free GET/HEAD path to probe',
  };
}

/**
 * Project-scoped MCP management service. Owns the write-side orchestration:
 * record mapping between the persistence shape and the neutral domain record,
 * organization resolution from the project, and the onboarding flows (upstream
 * test, catalog sync, OpenAPI import). Secrets are sealed inside the server
 * store and never leave this layer through a return value.
 */
export function createMcpManagementService(
  options: CreateMcpManagementServiceOptions,
): McpManagementService {
  const { stores, projectOrganizations, connectionPool } = options;
  const now = options.now ?? Date.now;

  async function orgOf(projectId: string): Promise<string> {
    return projectOrganizations.resolveOrganizationId(projectId);
  }

  async function withNotFoundAsNull<T>(run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (error) {
      if (isNotFoundError(error)) return null;
      throw error;
    }
  }

  function requirePool(): McpConnectionPool {
    if (!connectionPool) throw new McpFederationUnavailableError();
    return connectionPool;
  }

  /**
   * Resolve the active primary credential into the single outbound header the
   * runtimes inject verbatim. Returns `null` when the server has no active
   * primary → the upstream is called anonymously (no Authorization header).
   * The plaintext never leaves this layer beyond building the header.
   */
  async function upstreamCredential(
    organizationId: string,
    projectId: string,
    serverId: string,
  ): Promise<McpUpstreamCredential> {
    const unsealed = await stores.serverStore.unsealActiveCredential({
      organizationId,
      projectId,
      serverId,
    });
    if (!unsealed) return null;
    const header = mcpCredentialAuthHeader(unsealed.authMethod, unsealed.secret);
    return {
      headerName: header.name,
      headerValue: header.value,
      credentialIdentity: `${unsealed.credentialId}:${unsealed.secretVersion}`,
    };
  }

  /**
   * Project a live probe outcome onto the persisted `authStatus` axis. The
   * mapping is the contract:
   *  - reachable with a primary attached → `active`;
   *  - reachable anonymously (no primary) → `not_required`;
   *  - 401 with a primary attached → `invalid` (the configured secret rejected);
   *  - 401 anonymously → `missing` (auth IS required but no credential configured);
   *  - 403 / network_error / unsupported are diagnostics only — they never
   *    overwrite the persisted axis (403 may be permission scoping, not a bad
   *    identity; a network blip must not flip a working server to invalid).
   */
  async function recordProbeAuthAxis(input: {
    organizationId: string;
    projectId: string;
    serverId: string;
    hadPrimary: boolean;
    classification: McpDiscoveryClassification;
  }): Promise<void> {
    const next =
      input.classification === 'ok'
        ? input.hadPrimary
          ? 'active'
          : 'not_required'
        : input.classification === 'unauthorized'
          ? input.hadPrimary
            ? 'invalid'
            : 'missing'
          : null;
    if (next) {
      await stores.serverStore.recordServerAuthStatus({
        organizationId: input.organizationId,
        projectId: input.projectId,
        serverId: input.serverId,
        authStatus: next,
      });
    }
  }

  return {
    async getGatewaySettings(projectId): Promise<McpGatewaySettings> {
      const persisted = await stores.gatewaySettingsStore.getSettings(projectId);
      return persisted ?? defaultMcpGatewaySettings(projectId, now());
    },

    async setGatewayEnabled(projectId, enabled): Promise<McpGatewaySettings> {
      return stores.gatewaySettingsStore.setEnabled(projectId, enabled);
    },

    async listServers(projectId) {
      const organizationId = await orgOf(projectId);
      const records = await stores.serverStore.listServers({
        organizationId,
        projectId,
        includeDisabled: true,
      });
      return records.map(toDomainServer);
    },

    async listTools(projectId, serverId) {
      const organizationId = await orgOf(projectId);
      const records = await stores.catalogStore.listTools({
        organizationId,
        projectId,
        serverId,
      });
      return records.map(toDomainTool);
    },

    async listProjectCatalogTools(projectId): Promise<McpProjectCatalog> {
      const organizationId = await orgOf(projectId);
      const [rows, servers, catalogVersion] = await Promise.all([
        stores.catalogStore.listTools({ organizationId, projectId }),
        stores.serverStore.listServers({ organizationId, projectId, includeDisabled: true }),
        stores.catalogStore.getCatalogVersion(projectId),
      ]);

      const serverById = new Map(servers.map((server) => [server.id, toDomainServer(server)]));

      const builtInNames = new Set(
        BUILT_IN_HOSTED_TOOL_DESCRIPTORS.map((descriptor) => descriptor.name),
      );
      const views: McpCatalogToolView[] = [];
      for (const row of rows) {
        const tool = toDomainTool(row);
        // Hosted tools are code-defined and synthesized below. Persisted hosted
        // rows and federation name collisions are stale data, not a second truth.
        if (tool.serverId === null || builtInNames.has(tool.normalizedToolName)) continue;
        views.push(catalogViewFromPersistedTool(tool, serverById.get(tool.serverId) ?? null));
      }

      for (const descriptor of BUILT_IN_HOSTED_TOOL_DESCRIPTORS) {
        views.push(hostedDescriptorToCatalogView(descriptor, catalogVersion));
      }

      views.sort((a, b) => a.normalizedToolName.localeCompare(b.normalizedToolName));
      return { tools: views, catalogVersion };
    },

    async createServer(projectId, input: CreateMcpServerInput) {
      const organizationId = await orgOf(projectId);
      await assertUserValidHttpTarget(input.baseUrl, connectionPool);
      const record = await stores.serverStore.createServer({
        organizationId,
        projectId,
        displayName: input.displayName,
        sourceKind: input.sourceKind,
        baseUrl: input.baseUrl,
        openapiSpec: input.openapiSpec,
        enabled: input.enabled,
      });
      return toDomainServer(record);
    },

    async updateServer(projectId, serverId, input: UpdateMcpServerInput) {
      const organizationId = await orgOf(projectId);
      if (input.baseUrl !== undefined) {
        await assertUserValidHttpTarget(input.baseUrl, connectionPool);
      }
      return withNotFoundAsNull(async () =>
        toDomainServer(
          await stores.serverStore.updateServer({
            organizationId,
            projectId,
            serverId,
            ...input,
          }),
        ),
      );
    },

    async deleteServer(projectId, serverId) {
      const organizationId = await orgOf(projectId);
      try {
        await stores.serverStore.deleteServer({ organizationId, projectId, serverId });
        return true;
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
    },

    async testServer(projectId, serverId) {
      const pool = requirePool();
      const organizationId = await orgOf(projectId);
      const record = await stores.serverStore.getServer({ organizationId, projectId, serverId });
      try {
        await assertValidHttpTarget(record.baseUrl, connectionPool);
      } catch (error) {
        return {
          ok: false,
          connectionStatus: 'unreachable',
          message: error instanceof Error ? error.message : 'upstream unreachable',
          toolCount: null,
        };
      }
      const credential = await upstreamCredential(organizationId, projectId, serverId);
      const hadPrimary = credential !== null;
      try {
        const tools = await pool.listTools(toDomainServer(record), credential);
        await stores.serverStore.updateServer({
          organizationId,
          projectId,
          serverId,
          connectionStatus: 'reachable',
          lastPingAt: now(),
        });
        // Anonymous reach → not_required; authenticated success → active.
        await recordProbeAuthAxis({
          organizationId,
          projectId,
          serverId,
          hadPrimary,
          classification: 'ok',
        });
        return { ok: true, connectionStatus: 'reachable', message: null, toolCount: tools.length };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'upstream unreachable';
        await stores.serverStore.updateServer({
          organizationId,
          projectId,
          serverId,
          connectionStatus: 'unreachable',
          lastPingAt: now(),
        });
        // Anonymous 401 → missing; primary 401 → invalid. 403/network/unsupported
        // are diagnostics only and must not overwrite the persisted axis.
        await recordProbeAuthAxis({
          organizationId,
          projectId,
          serverId,
          hadPrimary,
          classification: classifyMcpDiscoveryError(error),
        });
        return { ok: false, connectionStatus: 'unreachable', message, toolCount: null };
      }
    },

    async discoverServer(projectId, serverId): Promise<McpServerDiscoveryResult> {
      const organizationId = await orgOf(projectId);
      const record = await stores.serverStore.getServer({ organizationId, projectId, serverId });
      try {
        await assertValidHttpTarget(record.baseUrl, connectionPool);
      } catch (error) {
        // A DNS failure is a reachability problem the discovery result can
        // express. A policy rejection (private address, malformed URL) is an
        // invalid target, not a discovery classification — surface it as a
        // user-fixable target error so the route answers 400.
        if (!(error instanceof McpUpstreamHostnameResolutionError)) {
          throw new McpUpstreamTargetError(errorMessage(error), { cause: error });
        }
        return {
          reachable: false,
          classification: 'network_error',
          message: error.message,
          tools: [],
        };
      }

      // Read-only probe: never writes status, lastPingAt, or the catalog.
      const credential = await upstreamCredential(organizationId, projectId, serverId);

      // OpenAPI servers have no live tools/list handshake. We still reach the
      // real upstream with a side-effect-free GET/HEAD (anonymous when no
      // primary), so 401/403/network are honestly classified. No safe probe
      // path → unsupported, never a silent success.
      if (record.sourceKind === 'openapi') {
        const probe = await probeOpenApiServerReachability(
          record.baseUrl ?? '',
          record.openapiSpec,
          credential,
        );
        if (!probe.ok) {
          return {
            reachable: false,
            classification: probe.classification,
            message: probe.message,
            tools: [],
          };
        }
        const discovered = openApiToMcpTools(record.openapiSpec);
        return {
          reachable: true,
          classification: 'ok',
          message: null,
          tools: discovered.map((tool) => ({
            id: '',
            organizationId,
            projectId,
            serverId,
            source: 'federation' as const,
            normalizedToolName: tool.normalizedToolName,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
            ...('httpMethod' in tool && tool.httpMethod ? { httpMethod: tool.httpMethod } : {}),
            ...('httpPath' in tool && tool.httpPath ? { httpPath: tool.httpPath } : {}),
            publishState: 'draft' as const,
            catalogVersion: 0,
            lastSyncedAt: null,
          })),
        };
      }

      try {
        const discovered = await requirePool().listTools(toDomainServer(record), credential);
        // Project the provisional tools onto the neutral record shape. They are
        // always draft: nothing here is persisted or published.
        const tools: McpToolRecord[] = discovered.map((tool) => ({
          id: '',
          organizationId,
          projectId,
          serverId,
          source: 'federation',
          normalizedToolName: tool.normalizedToolName,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          ...('httpMethod' in tool && tool.httpMethod ? { httpMethod: tool.httpMethod } : {}),
          ...('httpPath' in tool && tool.httpPath ? { httpPath: tool.httpPath } : {}),
          publishState: 'draft',
          catalogVersion: 0,
          lastSyncedAt: null,
        }));
        return { reachable: true, classification: 'ok', message: null, tools };
      } catch (error) {
        return {
          reachable: false,
          classification: classifyMcpDiscoveryError(error),
          message: error instanceof Error ? error.message.slice(0, 240) : 'upstream unreachable',
          tools: [],
        };
      }
    },

    async syncServerCatalog(projectId, serverId) {
      const organizationId = await orgOf(projectId);
      const record = await stores.serverStore.getServer({ organizationId, projectId, serverId });
      await assertUserValidHttpTarget(record.baseUrl, connectionPool);
      const credential = await upstreamCredential(organizationId, projectId, serverId);
      const discovered =
        record.sourceKind === 'openapi'
          ? openApiToMcpTools(record.openapiSpec)
          : await requirePool().listTools(toDomainServer(record), credential);

      // Drift detection: federation tools still published locally but no longer
      // exposed upstream are archived on sync so the data plane stops invoking
      // them. Hosted tools (serverId = null) are never touched here.
      const previouslyPublished = await stores.catalogStore.listTools({
        organizationId,
        projectId,
        serverId,
        publishState: 'published',
      });
      const discoveredNames = new Set(discovered.map((t) => t.normalizedToolName));

      // Sync materializes discovered tools as DRAFT: they are neither listable
      // nor invocable until the operator explicitly publishes them.
      const upserted: McpToolRecord[] = [];
      for (const tool of discovered) {
        const row = await stores.catalogStore.upsertTool({
          organizationId,
          projectId,
          serverId,
          normalizedToolName: tool.normalizedToolName,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          httpMethod: 'httpMethod' in tool ? tool.httpMethod : null,
          httpPath: 'httpPath' in tool ? tool.httpPath : null,
          publishState: 'draft',
          lastSyncedAt: now(),
        });
        upserted.push(toDomainTool(row));
      }

      const archived: McpToolRecord[] = [];
      for (const stale of previouslyPublished) {
        if (!discoveredNames.has(stale.normalizedToolName)) {
          const row = await stores.catalogStore.setPublishState({
            organizationId,
            projectId,
            toolId: stale.id,
            publishState: 'archived',
          });
          archived.push(toDomainTool(row));
        }
      }

      return {
        catalogVersion: await stores.catalogStore.getCatalogVersion(projectId),
        tools: upserted,
        archivedTools: archived,
      };
    },

    async updateToolPublishState(projectId, _serverId, toolId, publishState) {
      const organizationId = await orgOf(projectId);
      return withNotFoundAsNull(async () =>
        toDomainTool(
          await stores.catalogStore.setPublishState({
            organizationId,
            projectId,
            toolId,
            publishState,
          }),
        ),
      );
    },

    async importOpenApi(projectId, input) {
      const organizationId = await orgOf(projectId);
      const specUrl = input.specUrl?.trim() || undefined;
      const specText = input.specText?.trim() || undefined;
      if ((specUrl ? 1 : 0) + (specText ? 1 : 0) !== 1) {
        throw new OpenApiImportError('Provide exactly one OpenAPI spec URL or spec file.');
      }

      let spec: Record<string, unknown>;
      try {
        spec = specUrl
          ? parseOpenApiSpec(await fetchOpenApiSpecText(specUrl, connectionPool))
          : parseOpenApiSpec(specText as string);
      } catch (error) {
        if (error instanceof OpenApiSpecError) throw new OpenApiImportError(error.message);
        throw error;
      }

      const fallbackName = specUrl ? parseMcpOutboundUrl(specUrl).hostname : null;
      const displayName = input.displayName?.trim() || openApiSpecTitle(spec) || fallbackName;
      if (!displayName) {
        throw new OpenApiImportError('The spec has no info.title, so an MCP name is required.');
      }

      // OpenAPI carries its upstream base URL in the spec itself — there is no
      // live handshake to complete. A resolvable base URL is treated as reachable;
      // a spec with no server URL stays `unknown` (unprobed) until discovered.
      const baseUrl = openApiBaseUrl(spec);
      if (baseUrl) {
        try {
          await assertValidHttpTarget(baseUrl, connectionPool);
        } catch (error) {
          throw new OpenApiImportError(errorMessage(error));
        }
      }
      const server = await stores.serverStore.createServer({
        organizationId,
        projectId,
        displayName,
        sourceKind: 'openapi',
        baseUrl,
        openapiSpec: spec,
        enabled: true,
        connectionStatus: baseUrl ? 'reachable' : 'unknown',
      });
      const tools: McpToolRecord[] = [];
      for (const discovered of openApiToMcpTools(spec)) {
        const row = await stores.catalogStore.upsertTool({
          organizationId,
          projectId,
          serverId: server.id,
          normalizedToolName: discovered.normalizedToolName,
          title: discovered.title,
          description: discovered.description,
          inputSchema: discovered.inputSchema,
          httpMethod: discovered.httpMethod,
          httpPath: discovered.httpPath,
          // Imported tools start as drafts: they are not listable/invocable until
          // an explicit publish. Only explicit sync/publish mutates the live catalog.
          publishState: 'draft',
          lastSyncedAt: now(),
        });
        tools.push(toDomainTool(row));
      }
      return { server: toDomainServer(server), tools } satisfies ImportOpenApiResult;
    },

    async listCredentials(projectId, serverId) {
      const organizationId = await orgOf(projectId);
      const records = await stores.serverStore.listCredentials({
        organizationId,
        projectId,
        serverId,
        includeDisabled: true,
      });
      return records.map<McpServerCredentialRecord>((record) => ({
        id: record.id,
        serverId: record.serverId,
        label: record.label ?? '',
        kind: record.kind,
        authMethod: record.authMethod,
        role: record.role,
        enabled: record.enabled,
        lastVerifiedAt: record.lastVerifiedAt,
        createdAt: record.createdAt,
      }));
    },

    async createCredential(
      projectId,
      serverId,
      input: CreateMcpServerCredentialInput,
      actor: McpCredentialAuditActor,
    ) {
      const organizationId = await orgOf(projectId);
      // The store atomically writes the credential row AND the audit event in one
      // batch; the service must not write-then-append itself.
      const record = await stores.serverStore.createCredential({
        organizationId,
        projectId,
        serverId,
        label: input.label,
        secret: input.secret,
        authMethod: input.authMethod,
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        actor,
      });
      return {
        id: record.id,
        serverId: record.serverId,
        label: record.label ?? '',
        kind: record.kind,
        authMethod: record.authMethod,
        role: record.role,
        enabled: record.enabled,
        lastVerifiedAt: record.lastVerifiedAt,
        createdAt: record.createdAt,
      };
    },

    async testCredential(projectId, serverId, credentialId, actor: McpCredentialAuditActor) {
      const organizationId = await orgOf(projectId);
      const record = await stores.serverStore.getServer({ organizationId, projectId, serverId });
      const credential = await stores.serverStore.getCredential({
        organizationId,
        projectId,
        serverId,
        credentialId,
      });
      if (!credential) {
        return {
          ok: false,
          classification: 'network_error' as const,
          message: 'credential not found',
        };
      }
      // Isolation probe: unseal the named candidate (never the active primary)
      // and make a live upstream call carrying exactly that secret, so a
      // backup/candidate is verified on its own before promotion.
      const unsealed = await stores.serverStore.unsealCredential({
        organizationId,
        projectId,
        serverId,
        credentialId,
      });
      const header = mcpCredentialAuthHeader(unsealed.authMethod, unsealed.secret);
      const upstreamAuth: McpResolvedAuthHeader = {
        headerName: header.name,
        headerValue: header.value,
        credentialIdentity: `${unsealed.credentialId}:${unsealed.secretVersion}`,
      };
      let result: {
        ok: boolean;
        classification: 'ok' | 'network_error' | 'unauthorized' | 'forbidden' | 'unsupported';
        message: string | null;
      };
      try {
        await assertValidHttpTarget(record.baseUrl, connectionPool);
        if (record.sourceKind === 'openapi') {
          // Real side-effect-free probe: GET the first OpenAPI path carrying the
          // candidate's own auth header. No safe GET path → unsupported, never
          // a silent success.
          result = await probeOpenApiServerReachability(
            record.baseUrl ?? '',
            record.openapiSpec,
            upstreamAuth,
          );
        } else {
          await requirePool().listTools(toDomainServer(record), upstreamAuth);
          result = { ok: true, classification: 'ok' as const, message: null };
        }
      } catch (error) {
        result = {
          ok: false,
          classification: classifyMcpDiscoveryError(error),
          message: error instanceof Error ? error.message.slice(0, 240) : 'upstream unreachable',
        };
      }
      // The store records the test outcome (and its audit row) atomically: success
      // stamps lastVerifiedAt and unlocks promotion; failure leaves the candidate
      // unverified. The service never writes the lifecycle row itself.
      if (result.ok) {
        await stores.serverStore.recordCredentialTestSuccess({
          organizationId,
          projectId,
          serverId,
          credentialId,
          actor,
        });
      } else {
        await stores.serverStore.recordCredentialTestFailure({
          organizationId,
          projectId,
          serverId,
          credentialId,
          actor,
        });
      }
      return result;
    },

    async pauseCredential(projectId, serverId, credentialId, actor: McpCredentialAuditActor) {
      const organizationId = await orgOf(projectId);
      try {
        await stores.serverStore.pauseCredential({
          organizationId,
          projectId,
          serverId,
          credentialId,
          actor,
        });
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
      return true;
    },

    async resumeCredential(projectId, serverId, credentialId, actor: McpCredentialAuditActor) {
      const organizationId = await orgOf(projectId);
      try {
        await stores.serverStore.resumeCredential({
          organizationId,
          projectId,
          serverId,
          credentialId,
          actor,
        });
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
      return true;
    },

    async revokeCredential(projectId, serverId, credentialId, actor: McpCredentialAuditActor) {
      const organizationId = await orgOf(projectId);
      try {
        await stores.serverStore.revokeCredential({
          organizationId,
          projectId,
          serverId,
          credentialId,
          actor,
        });
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
      return true;
    },

    async promoteCredentialAsPrimary(
      projectId,
      serverId,
      credentialId,
      actor: McpCredentialAuditActor,
    ) {
      const organizationId = await orgOf(projectId);
      return withNotFoundAsNull(async () => {
        const record = await stores.serverStore.promoteCredentialAsPrimary({
          organizationId,
          projectId,
          serverId,
          credentialId,
          actor,
        });
        return {
          id: record.id,
          serverId: record.serverId,
          label: record.label ?? '',
          kind: record.kind,
          authMethod: record.authMethod,
          role: record.role,
          enabled: record.enabled,
          lastVerifiedAt: record.lastVerifiedAt,
          createdAt: record.createdAt,
        };
      });
    },

    async listPolicies(projectId) {
      const organizationId = await orgOf(projectId);
      const records = await stores.policyStore.listPolicies({ organizationId, projectId });
      return records.map(toDomainPolicy);
    },

    async createPolicy(projectId, input: CreateMcpAccessPolicyInput, createdBy) {
      const organizationId = await orgOf(projectId);
      const record = await stores.policyStore.createPolicy({
        organizationId,
        projectId,
        effect: input.effect,
        priority: input.priority,
        principalKind: input.principal.kind,
        principalRef: input.principal.ref,
        serverIds: input.serverIds,
        toolNames: input.toolNames,
        actions: input.actions,
        createdBy,
      });
      return toDomainPolicy(record);
    },

    async deletePolicy(projectId, policyId) {
      const organizationId = await orgOf(projectId);
      try {
        await stores.policyStore.deletePolicy({ organizationId, projectId, policyId });
        return true;
      } catch (error) {
        if (isNotFoundError(error)) return false;
        throw error;
      }
    },
  };
}
