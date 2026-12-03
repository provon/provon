export interface McpUsageTool {
  name: string;
  title: string;
  description: string;
}

export function buildMcpToolExamplePrompts(mcpLabel: string, tools: McpUsageTool[]): string[] {
  return tools.slice(0, 3).map((tool) => {
    const task = tool.description.trim() || tool.title.trim() || tool.name;
    return `Use ${tool.name} from ${mcpLabel} to ${lowercaseFirst(task).replace(/[.]$/, '')}.`;
  });
}

function lowercaseFirst(value: string): string {
  if (!value) return value;
  return value[0]!.toLowerCase() + value.slice(1);
}
