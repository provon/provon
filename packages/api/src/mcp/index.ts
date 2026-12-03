// MCP public DTOs — stable types for UI/CLI consumers.
// Routes and services import from `management-service.js` / `tool-gateway.js`;
// this re-export is the single public entry point so clients never infer types
// from Hono handlers. Domain records and enums live in `@provon/mcp/*` and
// are imported from there directly.

export type {
  McpToolGateway,
  McpToolCaller,
  McpToolInvocationScope,
  McpToolListFilter,
} from './tool-gateway.js';

export type {
  McpManagementService,
  CreateMcpServerInput,
  UpdateMcpServerInput,
  McpConnectionTestResult,
  SyncMcpCatalogResult,
  McpServerCredentialRecord,
  CreateMcpServerCredentialInput,
  ImportOpenApiInput,
  ImportOpenApiResult,
  CreateMcpAccessPolicyInput,
  McpProjectCatalog,
} from './management-service.js';

export { createMcpManagementRoutes } from './management/routes.js';
export type { McpManagementRoutesOptions } from './management/routes.js';
export { createMcpProxyRoutes } from './proxy/routes.js';
export type { McpProxyRoutesOptions } from './proxy/routes.js';
