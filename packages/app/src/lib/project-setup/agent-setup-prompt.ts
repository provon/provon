export type AgentSetupPromptInput = {
  projectId: string;
  gatewayBaseUrl: string;
  apiKey?: string | null;
};

export function buildAgentSetupPrompt(input: AgentSetupPromptInput): string {
  const { projectId, gatewayBaseUrl, apiKey } = input;
  const apiKeyLine = apiKey
    ? `A project API key is already available. Use it as PROVON_API_KEY and do not hard-code it in source files.\n`
    : `Create a project API key in the Workbench if one does not exist, then use it as PROVON_API_KEY. Do not hard-code it in source files.\n`;

  return [
    'Set up Provon for this repository.',
    '',
    `Target project: "${projectId}"`,
    `API base URL (OpenAI-compatible endpoint): ${gatewayBaseUrl}`,
    '',
    'Follow these steps:',
    '',
    '1. Inspect the codebase to identify existing model clients and local coding-agent configuration.',
    '2. Recommend the simplest integration path for tool-call guardrails and explain why:',
    '   - Agent Hook (preferred for Claude Code, Codex, Cursor and similar agents): run `provon hook install` so PreToolUse checks can block a tool call before the agent executes it. The same install captures session evidence for diagnostics; there is no separate ingest step. If `provon` is not on PATH, install the CLI first (`curl -fsSL https://provon.dev/install.sh | sh`).',
    '   - Official SDK (TypeScript/Python/Go): evaluate the pending tool call with the SDK and enforce the returned decision; the project is derived from the API key.',
    '   - DeepSeek Harness: run `provon plugin install dsh` to install the `@provon/dsh` plugin for in-process decisions and per-turn traces.',
    '   - OpenAI-compatible model routing: point the model client at the endpoint above and connect a provider key in Workbench **Models** so guardrails can block or redact at the model-call boundary.',
    '   Do not add extra OpenTelemetry exporters or standalone transcript uploads unless I explicitly ask for passive evidence.',
    apiKeyLine,
    '3. Wait for my confirmation before making any changes.',
    '4. Implement the confirmed path using the repository conventions.',
    '5. Run one call or agent session and verify the trace and guard decision appear in Provon Workbench.',
    '',
    'Do not invent APIs or commands. If unsure, ask me before proceeding.',
  ].join('\n');
}
