import { describe, expect, it } from 'vitest';
import { buildMcpAgentInstructions, buildMcpScopedEndpoint } from './mcp-agent-config';

const input = {
  endpoint: 'https://mcp.example.test/v1?mcp=duckduckgo',
  configName: 'duckduckgo',
  scope: 'project' as const,
};

describe('MCP scoped endpoint', () => {
  it('gives different MCP entries different endpoints', () => {
    const base = 'https://mcp.example.test/v1';
    expect(buildMcpScopedEndpoint(base, 'duckduckgo')).toBe(
      'https://mcp.example.test/v1?mcp=duckduckgo',
    );
    expect(buildMcpScopedEndpoint(base, 'mcp_srv_weather')).toBe(
      'https://mcp.example.test/v1?mcp=mcp_srv_weather',
    );
  });
});

describe('MCP agent configuration', () => {
  it('builds a Claude Code command that keeps the API key in an environment variable', () => {
    const result = buildMcpAgentInstructions('claude-code', input);

    expect(result.config).toContain('claude mcp add --transport http duckduckgo');
    expect(result.config).toContain('--scope project');
    expect(result.config).toContain('Bearer ${PROVON_API_KEY}');
    expect(result.config).not.toContain('x-provon-project-id');
    expect(result.config).toContain('https://mcp.example.test/v1?mcp=duckduckgo');
    expect(result.config).not.toMatch(/Bearer\s+(?!\$\{PROVON_API_KEY\})\S+/);
  });

  it('builds a Codex config with the bearer token environment variable', () => {
    const result = buildMcpAgentInstructions('codex', input);

    expect(result.config).toContain('[mcp_servers.duckduckgo]');
    expect(result.config).toContain('bearer_token_env_var = "PROVON_API_KEY"');
    expect(result.config).not.toContain('x-provon-project-id');
    expect(result.installLocation).toContain('.codex/config.toml');
    expect(result.config).not.toContain('Bearer ');
  });

  it('builds a Cursor config with an explicit local placeholder and no real secret', () => {
    const result = buildMcpAgentInstructions('cursor', input);
    const parsed = JSON.parse(result.config) as {
      mcpServers: Record<string, { url: string; headers: Record<string, string> }>;
    };
    const server = parsed.mcpServers['duckduckgo'];

    expect(server?.url).toBe('https://mcp.example.test/v1?mcp=duckduckgo');
    expect(server?.headers).toEqual({
      Authorization: 'Bearer <PROVON_API_KEY>',
    });
    expect(result.securityNotice).toMatch(/do not commit or share/i);
  });

  it('maps harness-specific scopes to their actual install locations', () => {
    expect(
      buildMcpAgentInstructions('claude-code', { ...input, scope: 'local' }).installLocation,
    ).toContain('this project only');
    expect(
      buildMcpAgentInstructions('claude-code', { ...input, scope: 'user' }).installLocation,
    ).toContain('all projects');
    expect(buildMcpAgentInstructions('cursor', { ...input, scope: 'user' }).installLocation).toBe(
      '~/.cursor/mcp.json',
    );
  });
});
