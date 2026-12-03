import type { McpServerCredentialRecord } from '@provon/api/mcp';
import type { McpCatalogToolView } from '@provon/mcp/catalog-view';
import type { McpAccessPolicy } from '@provon/mcp/policies';
import type { McpServerRecord } from '@provon/mcp/servers';
import type { McpToolRecord } from '@provon/mcp/tools';
import type { BuiltInMcpDefinition } from '../mcp-view-model';

export type McpDetailProject = { id: string; name: string; role: string };

export type BuiltInMcpDetailData = {
  kind: 'built_in';
  project: McpDetailProject;
  projectSlug: string;
  mcp: BuiltInMcpDefinition;
  tools: McpCatalogToolView[];
  policies: McpAccessPolicy[];
};

export type ConnectionMcpDetailData = {
  kind: 'connection';
  project: McpDetailProject;
  projectSlug: string;
  server: McpServerRecord;
  credentials: McpServerCredentialRecord[];
  tools: McpToolRecord[];
  policies: McpAccessPolicy[];
};

export type McpDetailData = BuiltInMcpDetailData | ConnectionMcpDetailData;
