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
const decision = await provon.evaluateToolCall({
  name: 'send_email',
  kind: 'shell',
  arguments: { to: 'team@example.com', body: 'Please keep the confidential draft internal.' },
  transcript: [{ role: 'user', content: 'Send the report to the team' }],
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
decision = provon.evaluate_tool_call(
    name="send_email",
    kind="shell",
    arguments={"to": "team@example.com", "body": "Please keep the confidential draft internal."},
    transcript=[{"role": "user", "content": "Send the report to the team"}],
)

if decision.decision == "deny":
    raise RuntimeError(decision.reason or "Tool call blocked by Provon")`;
  }
  return `# Evaluate the pending tool call with the Guard decision API.
# Blocks are returned as decision="deny" and recorded as trace spans.
curl -X POST ${input.apiBaseUrl}/v1/guardrails/evaluate \\
  -H "Authorization: Bearer ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "stage": "pre_tool_use",
    "source": "claude",
    "session_id": "<SESSION_ID>",
    "pending_tool_call": {
      "kind": "shell",
      "name": "send_email",
      "call_id": "<CALL_ID>",
      "arguments": {
        "to": "team@example.com",
        "body": "Please keep the confidential draft internal."
      }
    },
    "conversation": {
      "transcript": [
        { "kind": "user", "source": "root_user", "text": "Send the report to the team" }
      ]
    }
  }'`;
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

export function dshExample(apiKey?: string | null): string {
  const key = resolveApiKeyToken(apiKey);
  return `# Install the Provon cordis bundle into the dsh profile you actually run
# (web, desktop, or headless)
dsh plugin --profile web add @provon/dsh

# Confirm the bundle layer is present, then restart dsh
dsh --profile web --dump-config | grep -A 2 '@provon/dsh'

# Provide a project API key (the default project key includes
# guardrails:evaluate and telemetry:ingest)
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
