export const BUILT_IN_MCP_IDS = ['duckduckgo'] as const;
export type BuiltInMcpId = (typeof BUILT_IN_MCP_IDS)[number];

const BUILT_IN_MCP_TOOL_NAMES: Readonly<Record<BuiltInMcpId, readonly string[]>> = {
  duckduckgo: ['web_search'],
};

export function builtInMcpToolNames(mcpId: string): readonly string[] | null {
  return isBuiltInMcpId(mcpId) ? BUILT_IN_MCP_TOOL_NAMES[mcpId] : null;
}

function isBuiltInMcpId(value: string): value is BuiltInMcpId {
  return (BUILT_IN_MCP_IDS as readonly string[]).includes(value);
}
