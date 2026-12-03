export type McpAgentHarness = 'claude-code' | 'codex' | 'cursor';
export type McpAgentScope = 'local' | 'project' | 'user';

export interface McpAgentConfigInput {
  endpoint: string;
  configName: string;
  scope: McpAgentScope;
}

export interface McpAgentInstructions {
  config: string;
  configLabel: string;
  installLocation: string;
  securityNotice: string;
  verifySteps: string[];
}

export function buildMcpScopedEndpoint(endpoint: string, mcpId: string): string {
  const url = new URL(endpoint);
  url.searchParams.set('mcp', mcpId);
  return url.toString();
}

const API_KEY_ENVIRONMENT_VARIABLE = 'PROVON_API_KEY';

export function buildMcpAgentInstructions(
  harness: McpAgentHarness,
  input: McpAgentConfigInput,
): McpAgentInstructions {
  switch (harness) {
    case 'claude-code':
      return claudeCodeInstructions(input);
    case 'codex':
      return codexInstructions(input);
    case 'cursor':
      return cursorInstructions(input);
  }
}

function claudeCodeInstructions(input: McpAgentConfigInput): McpAgentInstructions {
  const scope = input.scope === 'project' ? 'project' : input.scope === 'user' ? 'user' : 'local';
  const apiKeyReference = '${' + API_KEY_ENVIRONMENT_VARIABLE + '}';
  const config = [
    `claude mcp add --transport http ${input.configName} \\`,
    `  --scope ${scope} \\`,
    `  --header 'Authorization: Bearer ${apiKeyReference}' \\`,
    `  '${input.endpoint}'`,
  ].join('\n');

  return {
    config,
    configLabel: 'Install command',
    installLocation:
      scope === 'project'
        ? '.mcp.json in this repository (shared through version control)'
        : scope === 'user'
          ? '~/.claude.json for all projects'
          : '~/.claude.json for this project only',
    securityNotice: `Set ${API_KEY_ENVIRONMENT_VARIABLE} before running Claude Code. The generated command references the environment variable and does not contain the secret.`,
    verifySteps: [
      'Restart Claude Code in an environment where PROVON_API_KEY is set.',
      'Run /mcp and confirm that provon shows a connected status.',
      'Ask one of the example prompts below and confirm that a Provon tool is called.',
    ],
  };
}

function codexInstructions(input: McpAgentConfigInput): McpAgentInstructions {
  const config = [
    `[mcp_servers.${input.configName}]`,
    `url = ${tomlString(input.endpoint)}`,
    `bearer_token_env_var = ${tomlString(API_KEY_ENVIRONMENT_VARIABLE)}`,
  ].join('\n');

  return {
    config,
    configLabel: 'config.toml',
    installLocation:
      input.scope === 'project'
        ? '.codex/config.toml in this trusted project'
        : '~/.codex/config.toml for the current user',
    securityNotice: `Set ${API_KEY_ENVIRONMENT_VARIABLE} before starting Codex. Codex reads the Bearer token from that environment variable.`,
    verifySteps: [
      'Restart the Codex CLI or IDE extension after saving config.toml.',
      'Run /mcp in Codex and confirm that provon is active.',
      'Ask one of the example prompts below and confirm that a Provon tool is called.',
    ],
  };
}

function cursorInstructions(input: McpAgentConfigInput): McpAgentInstructions {
  const config = JSON.stringify(
    {
      mcpServers: {
        [input.configName]: {
          url: input.endpoint,
          headers: {
            Authorization: `Bearer <${API_KEY_ENVIRONMENT_VARIABLE}>`,
          },
        },
      },
    },
    null,
    2,
  );

  return {
    config,
    configLabel: 'mcp.json',
    installLocation:
      input.scope === 'project' ? '.cursor/mcp.json in this repository' : '~/.cursor/mcp.json',
    securityNotice:
      'Replace <PROVON_API_KEY> locally before use. This configuration contains a secret after replacement, so do not commit or share it.',
    verifySteps: [
      'Save the configuration and restart Cursor.',
      'Open Cursor Settings → Tools & MCP and confirm that provon is enabled and its tools are listed.',
      'Ask one of the example prompts below and confirm that a Provon tool is called.',
    ],
  };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}
