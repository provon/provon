export type ApiSdkLanguage = 'sdk-ts' | 'sdk-python' | 'curl';

export type QuickstartGuide = 'hooks' | 'api-sdk' | 'dsh';

export function resolveApiKeyToken(apiKey: string | null | undefined): string {
  return apiKey ?? '<PROVON_API_KEY>';
}

/**
 * The Guard API is the decision surface every integration shares: send the
 * pending tool call as an evidence envelope and apply the returned allow /
 * deny decision. The official SDKs wrap the same endpoint.
 */
export function apiSdkExample(
  language: ApiSdkLanguage,
  input: { apiBaseUrl: string; apiKey?: string | null },
): string {
  const apiKey = resolveApiKeyToken(input.apiKey);
  if (language === 'sdk-ts') {
    return `// Install the official TypeScript SDK:
// npm install @provon/sdk
import { Provon } from '@provon/sdk';

const provon = new Provon({
  apiKey: '${apiKey}',
  baseUrl: '${input.apiBaseUrl}',
});

// Evaluate a tool call before the agent executes it.
// Keep conversationId stable for the whole session and echo decision.cursor.
const decision = await provon.evaluateToolCall({
  conversationId: 'session_123',
  name: 'send_email',
  kind: 'shell',
  arguments: { to: 'team@example.com', body: 'Please keep the confidential draft internal.' },
  delta: [{ role: 'user', content: 'Send the report to the team' }],
});

if (decision.decision === 'deny') {
  throw new Error(decision.reason ?? 'Tool call blocked by Provon');
}`;
  }
  if (language === 'sdk-python') {
    return `# Install the official Python SDK:
# pip install provon
from provon import Provon

provon = Provon(api_key="${apiKey}", base_url="${input.apiBaseUrl}")

# Evaluate a tool call before the agent executes it.
# Keep conversation_id stable and echo result.cursor on the next call.
decision = provon.evaluate_tool_call(
    conversation_id="session_123",
    name="send_email",
    kind="shell",
    arguments={"to": "team@example.com", "body": "Please keep the confidential draft internal."},
    delta=[{"role": "user", "content": "Send the report to the team"}],
)

if decision.decision == "deny":
    raise RuntimeError(decision.reason or "Tool call blocked by Provon")`;
  }
  return `# Guard a pending tool call with the synchronous Guard API.
# Blocks are returned as decision="deny" and recorded as trace spans.
curl -X POST ${input.apiBaseUrl}/v1/guard \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "source": "claude",
    "conversationId": "<CONVERSATION_ID>",
    "delta": [
      { "id": "msg_1", "kind": "user", "source": "root_user", "text": "Send the report to the team" }
    ],
    "toolCall": {
      "kind": "shell",
      "name": "send_email",
      "callId": "<CALL_ID>",
      "arguments": {
        "to": "team@example.com",
        "body": "Please keep the confidential draft internal."
      }
    }
  }'`;
}

export function hooksExample(): string {
  return `# Authenticate with the project that should guard these sessions
provon auth login

# Install the Agent Hook: tool-call decisions plus session evidence in one step
provon hook install

# Install for specific agents
# provon hook install --agent claude-code --agent codex

# Keep the hooks scoped to this repository
# provon hook install --project-dir .

# Then configure rules in the Provon Workbench → Rules`;
}

export function dshExample(apiKey?: string | null): string {
  const key = resolveApiKeyToken(apiKey);
  return `# One command installs the @provon/dsh bundle into the dsh profile
provon plugin install dsh --api-key "${key}"

# Or install manually into the profile you actually run (web, desktop, headless)
# dsh plugin --profile web add @provon/dsh

# Confirm the bundle layer is present, then restart dsh
dsh --profile web --dump-config | grep -A 2 '@provon/dsh'

# Alternatively provide a project API key via the environment (the default
# project key includes guard:invoke and telemetry:ingest)
export PROVON_API_KEY="${key}"

# Verify inside dsh: the /provon command reports the connection and mode
# /provon`;
}

export function highlightLanguageForApiSdk(
  language: ApiSdkLanguage,
): 'shell' | 'javascript' | 'python' {
  if (language === 'curl') return 'shell';
  if (language === 'sdk-python') return 'python';
  return 'javascript';
}
