export type ApiSdkLanguage = 'sdk-ts' | 'sdk-python' | 'sdk-go';

export type QuickstartGuide = 'hooks' | 'sdk' | 'dsh';

export function resolveApiKeyToken(apiKey: string | null | undefined): string {
  return apiKey ?? '<PROVON_API_KEY>';
}

/**
 * The official SDKs are the supported programmatic integration path for guard
 * decisions: construct a client with the project API key and base URL,
 * evaluate the pending tool call, and apply the returned allow / deny decision.
 */
export function apiSdkExample(
  language: ApiSdkLanguage,
  input: { apiBaseUrl: string; apiKey?: string | null },
): string {
  const apiKey = resolveApiKeyToken(input.apiKey);
  if (language === 'sdk-ts') {
    return `// Install the official TypeScript SDK:
// npm install @provon/sdk
import { Provon, userMessage } from '@provon/sdk';

const provon = new Provon({
  apiKey: '${apiKey}',
  baseUrl: '${input.apiBaseUrl}',
});

// Decide a tool call before the agent executes it.
// Keep conversationId stable for the whole session; GuardSession can own cursor state.
const verdict = await provon.guard.decide(
  {
    conversationId: 'session_123',
    toolCall: {
      kind: 'native_tool',
      name: 'send_email',
      arguments: { to: 'team@example.com', body: 'Please keep the confidential draft internal.' },
    },
    delta: [userMessage('Send the report to the team', { id: 'msg_1' })],
  },
  { onFailure: 'closed' },
);

if (!verdict.allowed) {
  throw new Error(verdict.reason ?? 'Tool call blocked by Provon');
}`;
  }
  if (language === 'sdk-go') {
    return `// Install the official Go SDK:
// go get github.com/provon/provon/sdk/go@latest
package main

import (
	"context"
	"fmt"

	provon "github.com/provon/provon/sdk/go"
)

func main() {
	client, err := provon.NewClient(
		"${apiKey}",
		provon.WithBaseURL("${input.apiBaseUrl}"),
	)
	if err != nil {
		panic(err)
	}

	// Decide a tool call before the agent executes it.
	// Keep ConversationID stable for the whole session; GuardSession can own cursor state.
	verdict, err := client.Guard.Decide(context.Background(), provon.GuardRequest{
		ConversationID: "session_123",
		ToolCall: provon.ToolCall{
			Kind:      provon.KindNativeTool,
			Name:      "send_email",
			Arguments: map[string]any{"to": "team@example.com", "body": "Please keep the confidential draft internal."},
		},
		Delta: []provon.TranscriptEntry{
			provon.UserMessage("Send the report to the team", provon.WithEntryID("msg_1")),
		},
	}, provon.GuardOptions{OnFailure: provon.FailureClosed})
	if err != nil {
		panic(err)
	}
	if !verdict.Allowed {
		panic(fmt.Sprintf("Tool call blocked by Provon: %s", verdict.Reason))
	}
}`;
  }
  return `# Install the official Python SDK:
# pip install provon
from provon import GuardRequest, Provon, ToolCall, user_message

provon = Provon(api_key="${apiKey}", base_url="${input.apiBaseUrl}")

# Decide a tool call before the agent executes it.
# Keep conversation_id stable for the whole session; GuardSession can own cursor state.
verdict = provon.guard.decide(
    GuardRequest(
        conversation_id="session_123",
        tool_call=ToolCall(
            kind="native_tool",
            name="send_email",
            arguments={"to": "team@example.com", "body": "Please keep the confidential draft internal."},
        ),
        delta=[user_message("Send the report to the team", id="msg_1")],
    ),
    on_failure="closed",
)

if not verdict.allowed:
    raise RuntimeError(verdict.reason or "Tool call blocked by Provon")`;
}

export function hooksExample(input: {
  projectId?: string;
  apiBaseUrl: string;
  apiKey?: string | null;
}): string {
  const apiKey = input.apiKey?.trim() ? shellQuote(input.apiKey.trim()) : "'<PROVON_API_KEY>'";
  const projectId = input.projectId?.trim() ? shellQuote(input.projectId.trim()) : "'<PROJECT_ID>'";
  const apiBaseUrl = input.apiBaseUrl.trim();
  return `# Install the CLI if provon is not on your PATH:
# curl -fsSL https://provon.dev/install.sh | sh

# Point the CLI at this Workbench's API origin
provon config set api-url ${shellQuote(apiBaseUrl)}

# Save this project's API key for the CLI (Workbench → Settings → API keys)
provon auth token set --api-key ${apiKey} --project ${projectId}

# Install the Agent Hook: tool-call decisions plus session evidence in one step
provon hook install

# Install for specific agents
# provon hook install --agent claude-code --agent codex

# Keep the hooks scoped to this repository
# provon hook install --project-dir .

# Then configure rules in the Provon Workbench → Settings → Rules`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function dshExample(input: { apiBaseUrl: string; apiKey?: string | null }): string {
  const key = resolveApiKeyToken(input.apiKey);
  const apiOrigin = input.apiBaseUrl.trim();
  return `# Install the CLI if provon is not on your PATH:
# curl -fsSL https://provon.dev/install.sh | sh

# One command installs the @provon/dsh bundle into the dsh profile
provon plugin install dsh --api-key ${shellQuote(key)} --api-origin ${shellQuote(apiOrigin)}

# Or install manually into the profile you actually run (web, desktop, headless)
# dsh plugin --profile web add @provon/dsh

# Confirm the bundle layer is present, then restart dsh
dsh --profile web --dump-config | grep -A 2 '@provon/dsh'

# Alternatively provide a project API key via the environment (the default
# project key includes guard:invoke and telemetry:ingest)
export PROVON_API_KEY=${shellQuote(key)}

# Verify inside dsh: the /provon command reports the connection and mode
# /provon`;
}

export function highlightLanguageForApiSdk(
  language: ApiSdkLanguage,
): 'javascript' | 'python' | 'go' {
  if (language === 'sdk-python') return 'python';
  if (language === 'sdk-go') return 'go';
  return 'javascript';
}
