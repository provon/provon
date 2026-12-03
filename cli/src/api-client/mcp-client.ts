import type {
  CreateMcpAccessPolicyInput,
  CreateMcpServerCredentialInput,
  CreateMcpServerInput,
  ImportOpenApiInput,
  ImportOpenApiResult,
  McpConnectionTestResult,
  McpServerCredentialRecord,
  SyncMcpCatalogResult,
  UpdateMcpServerInput,
} from '@provon/api/mcp';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
import { BaseApiClient } from './base-client.js';

/**
 * Project-scoped MCP gateway management client.
 *
 * Every path is resolved through `apiPath`, which prefixes
 * `/v1/projects/:projectId`; there is deliberately no global (non-project) MCP
 * HTTP route on the CLI. Request and response DTOs come from
 * the `@provon/api/mcp` façade and `@provon/mcp` domain types — the CLI never defines its own MCP shapes.
 */
export class McpApiClient extends BaseApiClient {
  // --- Servers -------------------------------------------------------------

  async listMcpServers(): Promise<{ servers: McpServerRecord[] }> {
    return this.requestJson('GET', this.apiPath('/mcp/servers'));
  }

  async createMcpServer(input: CreateMcpServerInput): Promise<{ server: McpServerRecord }> {
    return this.requestJson('POST', this.apiPath('/mcp/servers'), { json: input });
  }

  async updateMcpServer(
    serverId: string,
    input: UpdateMcpServerInput,
  ): Promise<{ server: McpServerRecord }> {
    return this.requestJson('PATCH', this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}`), {
      json: input,
    });
  }

  async deleteMcpServer(serverId: string): Promise<void> {
    await this.requestJson('DELETE', this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}`));
  }

  async testMcpServer(serverId: string): Promise<McpConnectionTestResult> {
    return this.requestJson(
      'POST',
      this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}/test`),
    );
  }

  async syncMcpServerCatalog(serverId: string): Promise<SyncMcpCatalogResult> {
    return this.requestJson(
      'POST',
      this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}/sync`),
    );
  }

  // --- Server credentials --------------------------------------------------

  async listMcpServerCredentials(
    serverId: string,
  ): Promise<{ credentials: McpServerCredentialRecord[] }> {
    return this.requestJson(
      'GET',
      this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}/credentials`),
    );
  }

  async createMcpServerCredential(
    serverId: string,
    input: CreateMcpServerCredentialInput,
  ): Promise<{ credential: McpServerCredentialRecord }> {
    return this.requestJson(
      'POST',
      this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}/credentials`),
      { json: input },
    );
  }

  async deleteMcpServerCredential(serverId: string, credentialId: string): Promise<void> {
    await this.requestJson(
      'DELETE',
      this.apiPath(
        `/mcp/servers/${encodeURIComponent(serverId)}/credentials/${encodeURIComponent(credentialId)}`,
      ),
    );
  }

  /** Isolation-test a stored credential against the upstream without promoting it. */
  async testMcpServerCredential(
    serverId: string,
    credentialId: string,
  ): Promise<{ ok: boolean; classification: string; message: string | null }> {
    return this.requestJson(
      'POST',
      this.apiPath(
        `/mcp/servers/${encodeURIComponent(serverId)}/credentials/${encodeURIComponent(credentialId)}/test`,
      ),
    );
  }

  /** Pause a credential: held, but never used on the outbound path. */
  async pauseMcpServerCredential(serverId: string, credentialId: string): Promise<void> {
    await this.requestJson(
      'POST',
      this.apiPath(
        `/mcp/servers/${encodeURIComponent(serverId)}/credentials/${encodeURIComponent(credentialId)}/pause`,
      ),
    );
  }

  /** Resume a previously paused credential. */
  async resumeMcpServerCredential(serverId: string, credentialId: string): Promise<void> {
    await this.requestJson(
      'POST',
      this.apiPath(
        `/mcp/servers/${encodeURIComponent(serverId)}/credentials/${encodeURIComponent(credentialId)}/resume`,
      ),
    );
  }

  /** Atomically cut over an isolation-verified credential as the server's primary. */
  async promoteMcpServerCredential(
    serverId: string,
    credentialId: string,
  ): Promise<{ credential: McpServerCredentialRecord }> {
    return this.requestJson(
      'POST',
      this.apiPath(
        `/mcp/servers/${encodeURIComponent(serverId)}/credentials/${encodeURIComponent(credentialId)}/promote`,
      ),
    );
  }

  /** Read-only upstream discovery: provisional tools, no catalog write. */
  async discoverMcpServer(serverId: string): Promise<{
    reachable: boolean;
    classification: string;
    message: string | null;
    tools: Array<{ id: string }>;
  }> {
    return this.requestJson(
      'POST',
      this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}/discover`),
    );
  }

  // --- Tools ---------------------------------------------------------------

  async listMcpServerTools(serverId: string): Promise<{ tools: McpToolRecord[] }> {
    return this.requestJson(
      'GET',
      this.apiPath(`/mcp/servers/${encodeURIComponent(serverId)}/tools`),
    );
  }

  async updateMcpToolPublishState(
    serverId: string,
    toolId: string,
    publishState: McpPublishState,
  ): Promise<{ tool: McpToolRecord }> {
    return this.requestJson(
      'PATCH',
      this.apiPath(
        `/mcp/servers/${encodeURIComponent(serverId)}/tools/${encodeURIComponent(toolId)}`,
      ),
      { json: { publishState } },
    );
  }

  // --- OpenAPI import ------------------------------------------------------

  async importMcpOpenApi(input: ImportOpenApiInput): Promise<ImportOpenApiResult> {
    return this.requestJson('POST', this.apiPath('/mcp/openapi/import'), { json: input });
  }

  // --- Policies ------------------------------------------------------------

  async listMcpPolicies(): Promise<{ policies: McpAccessPolicy[] }> {
    return this.requestJson('GET', this.apiPath('/mcp/policies'));
  }

  async createMcpPolicy(input: CreateMcpAccessPolicyInput): Promise<{ policy: McpAccessPolicy }> {
    return this.requestJson('POST', this.apiPath('/mcp/policies'), { json: input });
  }

  async deleteMcpPolicy(policyId: string): Promise<void> {
    await this.requestJson('DELETE', this.apiPath(`/mcp/policies/${encodeURIComponent(policyId)}`));
  }
}
