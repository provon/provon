export type ConfigFormat = 'json' | 'toml' | 'yaml' | 'shell';

/**
 * Everything an agent plan needs that is not agent-specific: the credential,
 * the resolved Gateway endpoints, and the OS environment agents read their own
 * config-dir overrides from.
 */
export interface SetupContext {
  /** Provon project API key (`sk_provon_…`) written into agent configs or the shell environment. */
  apiKey: string;
  /** HOME directory; global agent config paths resolve under it. */
  home: string;
  /** Process environment, used for agent-specific config dir overrides (CLAUDE_CONFIG_DIR, …). */
  env: Record<string, string | undefined>;
  /** OpenAI-compatible Gateway base URL, ending in `/v1`. */
  gatewayBaseUrl: string;
  /** Base URL for Anthropic-style clients; Claude Code appends `/v1/messages` itself. */
  anthropicBaseUrl: string;
  /** Provider-qualified default model id, e.g. `openai/gpt-4o-mini`. */
  defaultModel: string;
}

export interface EnvExport {
  name: string;
  value: string;
}

export interface FileChange {
  path: string;
  label: string;
  format: ConfigFormat;
  /** Restrict secret-bearing files to owner-only access (0600). */
  mode?: number;
  /** Receives the current contents (null when the file does not exist) and returns the next contents. */
  transform(current: string | null): string;
}

export interface AgentPlan {
  fileChanges: FileChange[];
  envExports: EnvExport[];
  notes: string[];
}

export interface CodingAgent {
  id: string;
  displayName: string;
  /** Whether the agent's global config location exists on this machine. */
  detect(ctx: SetupContext): Promise<boolean>;
  /** Primary config file this agent's plan edits. */
  configPath(ctx: SetupContext): string;
  buildPlan(ctx: SetupContext): AgentPlan;
}
