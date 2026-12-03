/**
 * Node-only MCP runtime adaptation (Federation tool gateway).
 *
 * This directory is the ONLY place the official v2 `@modelcontextprotocol/client`
 * SDK is used. It implements the runtime-agnostic `McpConnectionPool` port from
 * `@provon/mcp` and provides the supporting limits, credential header assembly,
 * RPC error mapping, bounded OTel spans, OpenAPI->MCP normalization, and the
 * read-only hosted tool allowlist. The Worker entrypoint must not import this.
 */

export {
  NodeMcpConnectionPool,
  createNodeMcpConnectionPool,
  type NodeMcpPoolOptions,
} from './connection-pool.js';
export { buildOutboundHeaders } from './credentials.js';
export { ConcurrencyLimiter, FixedWindowRateLimiter, type RateLimitResult } from './limits.js';
export { mapUpstreamError, McpUpstreamTimeoutError, type MappedMcpError } from './rpc-errors.js';
export { startMcpSpan, type McpSpan, type McpSpanEndOverride } from './otel.js';
export { openApiToMcpTools, type DiscoveredMcpTool } from '@provon/mcp/openapi';
export { normalizeToolName } from '@provon/mcp/tools';
