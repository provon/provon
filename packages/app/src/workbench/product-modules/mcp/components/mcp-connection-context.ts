import { getContext } from 'svelte';
import type { McpServerCredentialRecord } from '@provon/api/mcp';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpPublishState, McpToolRecord } from '@provon/mcp/tools';
import type { ConnectionMcpDetailData } from './mcp-detail-data';

export type McpConnectionController = {
  readonly data: ConnectionMcpDetailData;
  readonly tools: McpToolRecord[];
  readonly toolSummary: {
    total: number;
    published: number;
    draft: number;
    deprecated: number;
    archived: number;
  };
  readonly enabledCredentialCount: number;
  readonly authStatus: McpServerRecord['authStatus'];
  readonly canManage: boolean;
  readonly callable: boolean;
  readonly usageReady: boolean;
  readonly serversHref: string;
  readonly syncing: boolean;
  readonly testing: boolean;
  readonly catalogSyncedAt: number | null;
  readonly testingCredentialId: string | null;
  readonly promotingCredentialId: string | null;
  readonly discovering: boolean;
  handleTest: () => Promise<void>;
  handleSync: () => Promise<void>;
  handleToggleEnabled: (enabled: boolean) => Promise<void>;
  handleUpdatePublishState: (tool: McpToolRecord, state: McpPublishState) => Promise<void>;
  handleTestCredential: (credential: McpServerCredentialRecord) => Promise<void>;
  handlePauseCredential: (credential: McpServerCredentialRecord) => Promise<void>;
  handleResumeCredential: (credential: McpServerCredentialRecord) => Promise<void>;
  handlePromoteCredential: (credential: McpServerCredentialRecord) => Promise<void>;
  handleDiscover: () => Promise<void>;
  openEdit: () => void;
  openCredential: () => void;
  requestDeleteCredential: (credential: McpServerCredentialRecord) => void;
  requestDeleteServer: () => void;
};

export const MCP_CONNECTION_CONTEXT = Symbol('mcp-connection-controller');

export function useMcpConnectionController(): McpConnectionController {
  return getContext<McpConnectionController>(MCP_CONNECTION_CONTEXT);
}
