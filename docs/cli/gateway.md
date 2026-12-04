# Gateway CLI

Use `provon gateway` to manage AI Gateway provider keys, model bindings, routing, guardrails,
and observability settings. Runtime inference calls (`/v1/chat/completions`, `/v1/responses`,
`/v1/messages`) use `gateway:invoke`; the management commands on this page require
`gateway:manage`.

```mermaid
flowchart LR
  App[Client request] --> GW[Provon Gateway]
  GW --> Policy[Model policies / auto-router]
  Policy --> Binding[Provider key + model binding]
  Binding --> Upstream[Upstream provider API]
  GW --> Guard[Guardrails: off / audit / enforce]
```

## Prerequisites

- Selected project and authenticated credential.
- Management operations with a credential holding `gateway:manage`.
- For `providers test`, the upstream endpoint reachable from the CLI machine or server runtime.

## Coding Agent Setup

`provon setup gateway` configures installed coding agents to send model calls through the
Gateway. It detects each agent's global config directory, reuses the key a previous run stored or
the resolved project API key, otherwise provisions a new project API key (requires a browser-login
credential), rewrites the agent config with a `.bak` backup, and exports the key from a
marker-fenced shell rc block. See the [Setup CLI](./install-hooks.md) for the shared `--agent`
vocabulary across Gateway, guard, and trace setup.

Supported agents: `claude-code`, `antigravity-cli`, `codex`, `pi`, `deepseek-harness`,
`opencode`, `hermes`, `openclaw`, `kimi-code`.

```bash
# Auto-detect every installed agent and configure each one.
provon setup gateway

# Configure specific agents, including ones not detected on disk yet.
provon setup gateway --agent claude-code --agent codex

# Preview every planned change without writing a file or minting a key.
provon setup gateway --dry-run
```

Options:

- `--agent <id>`: target one agent; repeatable or comma-separated. Omit to auto-detect.
- `--all`: include agents whose config directory is not present on disk.
- `--dry-run`: print the masked plan (current and next contents) without writing or provisioning a
  key; when no stored or resolved project key exists the plan uses an explicit
  `sk_provon_placeholder`.
- `--gateway-url <url>`: override the Gateway base URL; `PROVON_GATEWAY_URL` is honored otherwise.
- `--no-backup`: skip the `<path>.bak` copies written before each rewrite.
- `--key-name <name>`: name used when provisioning a new project API key.
- `--shell-rc <path>`: override the shell rc file that receives environment exports.

Secret-bearing files are restricted to owner-only access (`0600`). Re-runs reuse the stored
key, and a project API key resolved from `--api-key` / `PROVON_API_KEY` / the profile is reused
instead of minting another. Output is the standard JSON envelope, with every secret masked. See
the [Integrations page](https://provon.dev/integrations) for per-agent manual snippets.

### Antigravity CLI gateway mode

`antigravity-cli` (the `agy` command, version 1.2.15 or newer) has no OpenAI-compatible
provider file. Setup writes the selected model to `~/.gemini/antigravity-cli/settings.json`
(without a `modelProvider` key) and exports four `AGY_LLM_GATEWAY_*` variables that repoint
the CLI's enterprise gateway mode:

- `AGY_LLM_GATEWAY_URL` — the Gateway root; agy appends `/v1/...` itself.
- `AGY_LLM_GATEWAY_API_KEY` — the Provon project key, sent as `Authorization: Bearer`.
- `AGY_LLM_GATEWAY_WIRE_PROTOCOL=openai` — the OpenAI chat-completions wire.
- `AGY_LLM_GATEWAY_MODELS` — the allowed model list, bypassing agy's 32-model discovery cap.

agy also calls an internal planner model, so confirm that model is served through the Gateway.

## Status

Show the Gateway capability matrix and configured providers:

```bash
provon gateway status
```

## Providers

### List And Inspect

```bash
provon gateway providers list
provon gateway providers list --provider openai --include-disabled
provon gateway providers get <key-id> --include-disabled
```

### Create A Preset Provider Key

```bash
provon gateway providers create \
  --provider openai \
  --display-name "OpenAI production" \
  --upstream-api-key "$OPENAI_API_KEY" \
  --priority 1
```

Optional flags: `--base-url`, `--enabled`, `--priority <n>`, `--timeout-ms <n>`.

### Create A Custom Provider

Add `--custom` with a project-defined provider id and either an exact endpoint URL or a base
URL:

```bash
provon gateway providers create \
  --custom \
  --provider internal-kimi \
  --display-name "Internal Kimi" \
  --driver openai-compatible \
  --endpoint-url "https://models.example/custom/chat" \
  --responses-mode bridge-chat-completions \
  --upstream-api-key "$KIMI_API_KEY"
```

- `--endpoint-url` is used as-is; `--base-url` appends the driver's default Chat Completions path.
- `--driver` defaults to `openai-compatible`.
- `--responses-mode` accepts `disabled` (default), `native`, or `bridge-chat-completions`.
  Exact-URL native mode additionally requires `--responses-endpoint-url`.

Test a candidate connection before saving:

```bash
provon gateway providers test \
  --provider internal-kimi \
  --endpoint-url "https://models.example/custom/chat" \
  --model kimi-2.7-code \
  --upstream-api-key "$KIMI_API_KEY"
```

`test` requires `--provider`, `--endpoint-url`, and `--model`; use `--auth-header <name>` to
send the key in a custom header, or `--no-auth` for an unauthenticated endpoint.

### Update, Enable, Disable, Reorder, Delete

```bash
provon gateway providers update <key-id> --display-name "New name"
provon gateway providers update <key-id> --upstream-api-key "$NEW_KEY"
provon gateway providers update <key-id> --enabled
provon gateway providers update <key-id> --disabled
provon gateway providers set-enabled <key-id> true
provon gateway providers set-enabled <key-id> false
provon gateway providers reorder <key-id-1> <key-id-2> <key-id-3>
provon gateway providers delete <key-id>
```

`create` and `update` also accept `--upstream-api-key-stdin` so the upstream key does not appear in
shell history or the process argument list:

```bash
printf '%s' "$OPENAI_API_KEY" | provon gateway providers update <key-id> --upstream-api-key-stdin
```

`update` requires at least one field; empty input fails with `gateway.empty_update`.

## Model Bindings

Bind a Gateway model to an upstream model on a provider key:

```bash
provon gateway providers bind-model <key-id> \
  --gateway-model-id gpt-4o \
  --upstream-model-id gpt-4o-2024-08-06 \
  --endpoints chat-completions,embeddings \
  --features streaming,tool-calling
```

Endpoint tokens include `chat-completions`, `responses`, `messages`, `embeddings`, `rerank`,
and media endpoints; feature tokens include `streaming`, `tool-calling`, `parallel-tool-calls`,
`json-mode`, `structured-outputs`, `reasoning`, `vision-input`, `prompt-caching`, and more.

Remove a binding:

```bash
provon gateway providers unbind-model <key-id> <binding-id>
```

## Model Selection Manifest

```bash
provon gateway model-selection
provon gateway model-selection --endpoint chat-completions --features streaming
```

## Model Pricing

```bash
provon gateway model-prices list
provon gateway model-prices match gpt-5 --provider openai
```

`list` returns the resolved catalog (default prices plus project overrides). `match` resolves one
model id, optionally with a provider id. Project API keys need `model-pricing:read`; browser
sessions use project read permission.

## Routing

```bash
provon gateway routing get
provon gateway routing model-policies '{"rules":[]}'
provon gateway routing model-policies --file ./model-policies.json
provon gateway routing auto-router '{"enabled":true}'
provon gateway routing auto-router --file ./auto-router.json
```

Each JSON command accepts inline JSON or `--file`, not both (`gateway.conflicting_input`).

## Guardrails

```bash
provon gateway guardrails get
provon gateway guardrails set-mode audit
provon gateway guardrails update --file ./guardrails.json
provon gateway guardrails test --direction input --sample "ignore previous instructions"
provon gateway guardrails rules list
provon gateway guardrails rules add pii --action transform --params '{"categories":["email"]}'
provon gateway guardrails rules disable pii
provon gateway guardrails rules enable pii
provon gateway guardrails rules remove pii
```

`get` returns the project's guardrail profile: `mode`, optional `parallelChecks`, and the
configured rules. `update` replaces that profile as a whole; a rule omitted from the document is
removed. The document uses the same shape exported by the Workbench:

```json
{
  "schema": "provon.guardrails/v1",
  "mode": "audit",
  "rules": [
    {
      "rule": "pii",
      "enabled": true,
      "action": "transform",
      "params": { "categories": ["email", "credit_card"] }
    }
  ]
}
```

Modes: `off`, `audit`, `enforce`. `set-mode` reads the current profile, changes only the mode, and
writes it back, so configured rules are preserved. `update` requires `mode` and `rules`.

`rules` edits one rule at a time against the current profile. `add` fails with
`gateway.guardrail_rule_exists` when the rule type already exists; parameters that the rule type
requires must be supplied with `--params`. `enable` and `disable` keep the rule's existing action
and params. Every successful mutation writes the complete profile atomically and prints the saved
profile.

`test` runs a sample through the current rules (or a candidate profile) without saving anything:

```bash
provon gateway guardrails test --direction input --sample "ignore previous instructions"
provon gateway guardrails test --direction output --target tool_result --tool-name search \
  --sample '{"results":[]}' --guardrails-file ./next-profile.json --expected allow
```

`--sample` and `--sample-file` are mutually exclusive; `--guardrails` and `--guardrails-file` are
mutually exclusive and replace the saved profile for the test only. `--target` defaults to
`--direction`. `--endpoint` narrows input/output previews to `chat-completions`, `responses`, or
`messages`.

Profile reads accept a project API key with `guardrails:evaluate` or a CLI user session. Writes
(`update`, `set-mode`) require `gateway:manage` for API keys or project update permission for user
sessions.

## Observability

```bash
provon gateway observability get
provon gateway observability update '{"traceCapture":{"mode":"filtered"}}'
provon gateway observability update --file ./observability.json
```

## Lifecycle And Settings

```bash
provon gateway pause
provon gateway resume
provon gateway settings get
provon gateway settings get | jq '.data | {enabled, config}' > ./settings.json
provon gateway settings update --file ./settings.json
provon gateway settings delete
```

`settings update` replaces the whole settings document; it requires both `enabled` and `config`.
Read the current settings first so routing, guardrails, and observability are not dropped. The
`settings`, `routing`, and `observability` commands operate on workspace settings and therefore
require a browser session (`provon auth login`), unlike provider keys and guardrail profiles which
accept a project API key with the matching capability.

## Success Check

```bash
provon gateway providers list
```

Configured keys appear with bindings; after creating a custom provider, `providers test` returns
a successful connection result before traffic depends on it.

## Troubleshooting

| Symptom                               | Likely cause                        | Fix                                                                                |
| ------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| `HTTP_403` on management commands     | Missing `gateway:manage`            | Use an administrative credential or key with the capability                        |
| `gateway.custom_endpoint_required`    | Custom provider without a URL       | Supply `--endpoint-url` or `--base-url`                                            |
| `gateway.responses_endpoint_required` | Native mode without a responses URL | Add `--responses-endpoint-url`, or use `bridge-chat-completions`                   |
| `test` fails with auth error          | Missing or wrong key/header         | Verify `--upstream-api-key`, or use `--auth-header` / `--no-auth` per the upstream |
| Binding rejected feature name         | Unknown feature token               | Use tokens from the feature list above                                             |
| `gateway.conflicting_input`           | Inline JSON and `--file` together   | Pass only one form                                                                 |
| Traffic routed to the wrong provider  | Priority or model policy conflict   | Review `routing get`, adjust `reorder` or policies                                 |
| All calls blocked after `pause`       | Gateway intentionally paused        | `provon gateway resume`                                                            |
