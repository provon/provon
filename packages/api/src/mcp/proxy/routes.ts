import { Hono, type Context } from 'hono';
import type { AuthResolver } from '@provon/auth/resolver';
import { defaultAuthResolver } from '@provon/auth/resolver';
import type { RequestContext } from '@provon/auth/request-context';
import { builtInMcpToolNames } from '@provon/mcp/built-in-mcps';
import type { McpToolRecord } from '@provon/mcp/tools';
import {
  McpServer,
  createMcpHandler,
  fromJsonSchema,
  type AuthInfo,
  type CallToolResult,
  type McpRequestContext,
} from '@modelcontextprotocol/server';
import { createMcpHonoApp } from '@modelcontextprotocol/hono';
import {
  isResponse,
  requireApiKeyCapability,
  resolveRequestContext,
} from '../../auth/request-authorization.js';
import { badRequestResponse, jsonErrorResponse } from '../../http/hono/responses.js';
import type { McpToolListFilter } from '../tool-gateway.js';
import type { McpToolGateway, McpToolCaller, McpToolInvocationScope } from '../tool-gateway.js';

export interface McpProxyRoutesOptions {
  authResolver?: AuthResolver;
  toolGateway?: McpToolGateway;
  endpointPath?: string;
  serverName?: string;
  serverVersion?: string;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  maxRequestBodySize?: number;
}

export const MCP_ID_QUERY = 'mcp';

/**
 * Per-request state resolved once in the Hono handler and handed to the MCP
 * factory through the SDK's `authInfo` channel. The factory never re-reads
 * authorization or the tool gateway.
 */
interface McpIngress {
  readonly mcpId: string;
  readonly scope: McpToolInvocationScope;
  /** The JSON-RPC envelope the Hono body middleware already parsed. */
  readonly envelope?: unknown;
}

export function requireMcpProxyId(request: Request): string | Response {
  const mcpId = new URL(request.url).searchParams.get(MCP_ID_QUERY)?.trim();
  if (mcpId) return mcpId;
  return badRequestResponse(
    `MCP sessions require an explicit \`${MCP_ID_QUERY}\` query parameter.`,
    'MCP_ID_REQUIRED',
  );
}

function listFilterFor(mcpId: string): McpToolListFilter {
  const builtInNames = builtInMcpToolNames(mcpId);
  return builtInNames
    ? { kind: 'hosted', names: new Set(builtInNames) }
    : { kind: 'federationServer', serverId: mcpId };
}

/**
 * The narrow slice of the parsed JSON-RPC envelope that decides which tools
 * the per-request server must register: tools/call only needs the single named
 * tool; notifications need none; everything else advertises the filtered set.
 */
function requiredToolName(envelope: unknown): string | null {
  if (typeof envelope !== 'object' || envelope === null) return null;
  const method = (envelope as { method?: unknown }).method;
  if (method !== 'tools/call') return null;
  const params = (envelope as { params?: unknown }).params;
  if (typeof params !== 'object' || params === null) return null;
  const name = (params as { name?: unknown }).name;
  return typeof name === 'string' ? name : null;
}

function isNotificationEnvelope(envelope: unknown): boolean {
  if (typeof envelope !== 'object' || envelope === null) return false;
  const method = (envelope as { method?: unknown }).method;
  return typeof method === 'string' && method.startsWith('notifications/');
}

function toCaller(ctx: RequestContext): McpToolCaller | null {
  if (ctx.actor.type === 'api_key') {
    return {
      projectId: ctx.projectId,
      organizationId: ctx.organizationId,
      principal: { kind: 'api_key', ref: ctx.actor.apiKeyId },
    };
  }
  if (ctx.actor.type === 'user') {
    return {
      projectId: ctx.projectId,
      organizationId: ctx.organizationId,
      principal: { kind: 'user', ref: ctx.actor.userId },
    };
  }
  return null;
}

export function createMcpProxyRoutes(opts: McpProxyRoutesOptions): Hono {
  const authResolver = opts.authResolver ?? defaultAuthResolver();
  const toolGateway = opts.toolGateway;
  const serverName = opts.serverName ?? 'provon-mcp';
  const serverVersion = opts.serverVersion ?? '0.1.0';

  const app = createMcpHonoApp({
    ...(opts.allowedHosts ? { allowedHosts: opts.allowedHosts } : {}),
    ...(opts.allowedOrigins ? { allowedOrigins: opts.allowedOrigins } : {}),
    ...(opts.maxRequestBodySize ? { maxRequestBodySize: opts.maxRequestBodySize } : {}),
  });

  const handler = createMcpHandler(
    async (mcpCtx: McpRequestContext): Promise<McpServer> => {
      // Authorization and caller resolution happen exactly once, in serve();
      // the SDK only forwards them here.
      const ingress = mcpCtx.authInfo as McpIngress | undefined;
      if (!ingress) throw new Error('MCP request is missing its resolved ingress context.');
      const server = new McpServer({ name: serverName, version: serverVersion });

      const calledToolName = requiredToolName(ingress.envelope);
      let tools: McpToolRecord[];
      if (calledToolName !== null) {
        // tools/call hot path: resolve and register the one tool instead of
        // materializing the whole project catalog per request.
        const tool = await ingress.scope.describeTool(calledToolName);
        tools = tool ? [tool] : [];
      } else if (isNotificationEnvelope(ingress.envelope)) {
        tools = [];
      } else {
        // initialize advertises capabilities and tools/list serves the set the
        // connection addresses (`?mcp=<id>`).
        tools = await ingress.scope.listTools(listFilterFor(ingress.mcpId));
      }

      for (const tool of tools) {
        server.registerTool(
          tool.normalizedToolName,
          {
            ...(tool.title ? { title: tool.title } : {}),
            ...(tool.description ? { description: tool.description } : {}),
            inputSchema: fromJsonSchema(tool.inputSchema),
          },
          async (args): Promise<CallToolResult> => {
            const result = await ingress.scope.invokeTool(tool.normalizedToolName, args);
            return {
              content: result.content as CallToolResult['content'],
              ...(result.structuredContent !== undefined
                ? { structuredContent: result.structuredContent }
                : {}),
              ...(result.isError ? { isError: true } : {}),
            };
          },
        );
      }
      return server;
    },
    {
      legacy: 'stateless',
      onerror: () => {
        /* reporting only; the handler already shapes its own response */
      },
    },
  );

  const serve = async (c: Context) => {
    const mcpId = requireMcpProxyId(c.req.raw);
    if (isResponse(mcpId)) return mcpId;

    const requestContext = await resolveRequestContext(authResolver, c.req.raw);
    if (isResponse(requestContext)) return requestContext;

    if (requestContext.actor.type !== 'api_key') {
      return jsonErrorResponse(401, 'UNAUTHORIZED', 'MCP ingress requires a project API key.');
    }
    const capabilityError = requireApiKeyCapability(requestContext, 'mcp:invoke');
    if (capabilityError) return capabilityError;

    const caller = toCaller(requestContext);
    if (!caller) {
      return jsonErrorResponse(403, 'FORBIDDEN', 'Principal cannot invoke MCP tools.');
    }
    if (!toolGateway) {
      return jsonErrorResponse(
        501,
        'MCP_TOOL_GATEWAY_UNAVAILABLE',
        'MCP tool gateway is not configured for this runtime.',
      );
    }

    const scope = toolGateway.scope(caller);
    // Project-wide master switch: when the MCP gateway is paused, refuse every
    // request (including initialize) before any tool is advertised or invoked.
    if (!(await scope.isEnabled())) {
      return jsonErrorResponse(
        503,
        'MCP_PAUSED',
        'The MCP tool gateway is paused for this project.',
      );
    }

    const envelope = c.get('parsedBody') as unknown;
    const ingress: McpIngress = { mcpId, scope, envelope };
    // Passing parsedBody lets the SDK skip re-reading the request body. The
    // SDK's AuthInfo is an OAuth token shape; Provon uses the channel to carry
    // the already-resolved per-request ingress context.
    return handler.fetch(c.req.raw, {
      authInfo: ingress as unknown as AuthInfo,
      parsedBody: envelope,
    });
  };

  app.all(opts.endpointPath ?? '/mcp/v1', (c) => serve(c));
  return app;
}
