/**
 * Direct HTTP federation for OpenAPI-sourced MCP tools.
 *
 * OpenAPI servers are REST endpoints, not MCP servers. They must not be routed
 * through the MCP client transport. This module builds a fetch request from the
 * catalog tool's stored method/path, injects the sealed credential server-side,
 * enforces SSRF/private-network rules, and bounds the response size.
 */

import type { McpCallToolOutput, McpUpstreamCredential } from '@provon/mcp/connection-pool';
import type { McpServerRecord } from '@provon/mcp/servers';
import { assertAllowedMcpOutboundUrl, type McpOutboundUrlPolicy } from '@provon/mcp/outbound-url';

const MAX_RESPONSE_BYTES = 1_000_000; // 1 MB
const DEFAULT_TIMEOUT_MS = 30_000;

export type CallOpenApiToolOptions = McpOutboundUrlPolicy;

/**
 * Execute an OpenAPI-federated tool call directly via fetch.
 *
 * Path parameters in `httpPath` (e.g. `/users/{id}`) are substituted from `args`.
 * Remaining args become query parameters. For POST/PUT/PATCH, args become the JSON body.
 * The sealed credential is injected as a Bearer token; inbound headers are never forwarded.
 */
export async function callOpenApiTool(
  server: McpServerRecord,
  credential: McpUpstreamCredential,
  httpMethod: string,
  httpPath: string,
  args: unknown,
  options: CallOpenApiToolOptions = {},
): Promise<McpCallToolOutput> {
  if (!server.baseUrl) {
    return {
      content: [{ type: 'text', text: 'OpenAPI server has no base URL configured.' }],
      isError: true,
      rpcErrorCode: -32001,
    };
  }

  let url: URL;
  try {
    url = new URL(httpPath, server.baseUrl);
  } catch {
    return {
      content: [{ type: 'text', text: `Invalid OpenAPI path: ${httpPath}` }],
      isError: true,
      rpcErrorCode: -32602,
    };
  }

  try {
    await assertAllowedMcpOutboundUrl(url.toString(), options);
  } catch {
    return {
      content: [{ type: 'text', text: 'OpenAPI upstream target is blocked.' }],
      isError: true,
      rpcErrorCode: -32001,
    };
  }

  // Substitute path parameters from args.
  const argRecord = (args ?? {}) as Record<string, unknown>;
  let resolvedPath = url.pathname;
  for (const [key, value] of Object.entries(argRecord)) {
    const placeholder = `{${key}}`;
    if (resolvedPath.includes(placeholder)) {
      resolvedPath = resolvedPath.replaceAll(placeholder, encodeURIComponent(String(value)));
      delete argRecord[key];
    }
  }
  url.pathname = resolvedPath;

  // Remaining args become query parameters for GET, or body for write methods.
  const method = httpMethod.toUpperCase();
  const headers: Record<string, string> = {};

  // Inject the resolved upstream header server-side only. A null credential means
  // an anonymous call: no Authorization (and no other auth header) is set.
  if (credential) {
    headers[credential.headerName] = credential.headerValue;
  }

  const init: RequestInit = { method, headers, redirect: 'error' };

  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(argRecord);
  } else {
    for (const [key, value] of Object.entries(argRecord)) {
      url.searchParams.set(key, String(value));
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url.toString(), { ...init, signal: controller.signal });
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return {
        content: [{ type: 'text', text: 'Upstream response exceeds the 1 MB size limit.' }],
        isError: true,
        rpcErrorCode: -32001,
      };
    }
    return {
      content: [{ type: 'text', text }],
      isError: !response.ok,
      ...(response.ok ? {} : { rpcErrorCode: -32001 }),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OpenAPI fetch failed';
    return {
      content: [{ type: 'text', text: message }],
      isError: true,
      rpcErrorCode: -32000,
    };
  } finally {
    clearTimeout(timer);
  }
}
