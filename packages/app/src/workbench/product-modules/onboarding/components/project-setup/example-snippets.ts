export type GatewayLanguage = 'curl' | 'javascript' | 'python';

export function resolveApiKeyToken(apiKey: string | null | undefined): string {
  return apiKey ?? '<PROVON_API_KEY>';
}

export function gatewayExample(
  language: GatewayLanguage,
  input: { gatewayBaseUrl: string; apiKey?: string | null },
): string {
  const apiKey = resolveApiKeyToken(input.apiKey);
  if (language === 'curl') {
    return `# Note: Configure your upstream provider key in AI Gateway -> Providers before calling
curl ${input.gatewayBaseUrl}/chat/completions \
  -H "Authorization: Bearer ${apiKey}" \
  -H "Content-Type: application/json" \
  -H "x-otel-gen-ai-conversation-id: <CONVERSATION_ID>" \
  -H "x-otel-user-id: <USER_ID>" \
  -H "x-otel-gen-ai-agent-id: <AGENT_ID>" \
  -H "x-otel-gen-ai-agent-name: <AGENT_NAME>" \
  -d '{
    "model": "<PROVIDER/MODEL>",
    "messages": [{ "role": "user", "content": "Hello from Provon AI Gateway" }]
  }'`;
  }
  if (language === 'javascript') {
    return `import OpenAI from 'openai';

// Note: Configure your provider key in AI Gateway -> Providers before calling
const client = new OpenAI({
  apiKey: '${apiKey}',
  baseURL: '${input.gatewayBaseUrl}',
  defaultHeaders: {
    'x-otel-gen-ai-conversation-id': '<CONVERSATION_ID>',
    'x-otel-user-id': '<USER_ID>',
    'x-otel-gen-ai-agent-id': '<AGENT_ID>',
    'x-otel-gen-ai-agent-name': '<AGENT_NAME>',
  },
});

const completion = await client.chat.completions.create({
  // Replace with your configured model in Providers (e.g. openai/gpt-4o-mini, anthropic/claude-3-5-sonnet)
  model: '<PROVIDER/MODEL>',
  messages: [{ role: 'user', content: 'Hello from Provon AI Gateway' }],
});`;
  }
  return `from openai import OpenAI

# Note: Configure your provider key in AI Gateway -> Providers before calling
client = OpenAI(
    api_key="${apiKey}",
    base_url="${input.gatewayBaseUrl}",
)

completion = client.chat.completions.create(
    extra_headers={
        "x-otel-gen-ai-conversation-id": "<CONVERSATION_ID>",
        "x-otel-user-id": "<USER_ID>",
        "x-otel-gen-ai-agent-id": "<AGENT_ID>",
        "x-otel-gen-ai-agent-name": "<AGENT_NAME>",
    },
    # Replace with your configured model in Providers (e.g. openai/gpt-4o-mini, anthropic/claude-3-5-sonnet)
    model="<PROVIDER/MODEL>",
    messages=[{"role": "user", "content": "Hello from Provon AI Gateway"}],
)`;
}

export function hooksExample(): string {
  return `# Authenticate with the project that should guard these sessions
provon auth login

# Install guard and trace hooks for every detected coding tool
provon setup guard
provon setup ingest

# Install for specific agents
# provon setup guard --agent claude-code --agent codex
# provon setup ingest --agent claude-code --agent codex

# Keep the hooks scoped to this repository
# provon setup guard --project-dir .
# provon setup ingest --project-dir .`;
}

export function highlightLanguageForGateway(
  language: GatewayLanguage,
): 'shell' | 'javascript' | 'python' {
  return language === 'curl' ? 'shell' : language;
}
