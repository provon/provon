# API Keys CLI

Use `provon api-keys` to manage project API keys and their Gateway usage policies. These
commands require a project-scoped credential: select one with `provon project use <id>`, pass
`--project <id>`, or set `PROVON_PROJECT_ID`.

## Prerequisites

- A **browser session** (`provon auth login`) — project API keys are not accepted by these routes
  and return `auth.session_required`.
- The active project id.
- The session needs `workspace:read` to list keys; key management requires the project's
  `project:apiKeys:write` permission.

## List API Keys

```bash
provon api-keys list
```

The list shows key metadata (id, name, status, capabilities, created time). Plaintext values
are never returned by list or get responses.

## Create An API Key

```bash
provon api-keys create --name "CI deployment"
```

Restrict capabilities with a comma-separated list:

```bash
provon api-keys create \
  --name "Read-only telemetry" \
  --capabilities telemetry:read
```

When `--capabilities` is omitted, the key receives the default capability set:

| Default capability   | Covers                                                                     |
| -------------------- | -------------------------------------------------------------------------- |
| `telemetry:ingest`   | OTLP uploads from agent hooks and SDKs                                     |
| `telemetry:read`     | Trace read commands                                                        |
| `diagnostics:read`   | Finding and rule read commands                                             |
| `rules:read`         | Unified Rules document reads                                               |
| `gateway:invoke`     | Proxied Gateway requests                                                   |
| `evaluations:invoke` | Unified eval stages: tool-call decisions and settled conversation analysis |
| `model-pricing:read` | Model pricing lookups                                                      |
| `workspace:read`     | Organization and project read commands                                     |

Additional grantable capabilities:

| Capability            | Typical use                                           |
| --------------------- | ----------------------------------------------------- |
| `diagnostics:write`   | Finding review updates, handoffs, runs, and backfills |
| `rules:write`         | Rule configuration and reset through the Rules API    |
| `gateway:manage`      | Provider, routing, and Gateway administration         |
| `model-pricing:write` | Pricing record writes                                 |
| `workspace:write`     | Organization and project writes                       |
| `models:manage`       | Model catalog administration                          |

### Success Check

The create response returns the plaintext key (prefixed `sk_provon_`) once. Save it immediately
in a secret manager; it cannot be recovered later. Verify it works:

```bash
PROVON_API_KEY="<plaintext-key>" provon traces list
```

## Rename An API Key

```bash
provon api-keys rename <key-id> --name "Updated name"
```

## Revoke An API Key

```bash
provon api-keys revoke <key-id>
```

Revocation takes effect on subsequent requests; in-flight requests are not interrupted.

## Usage Policies

Usage policies limit how an API key consumes Gateway resources. Each policy is a rate limit or
a budget, scoped to the whole key or, with `--model`, to one model on that key.

Create a policy:

```bash
provon api-keys usage-policies create <key-id> \
  --metric requests \
  --mode rate_limit \
  --limit 1000 \
  --window hour
```

Limit the policy to a single model:

```bash
provon api-keys usage-policies create <key-id> \
  --model gpt-4o \
  --metric cost_usd \
  --mode budget \
  --limit 50 \
  --window month
```

### Policy Reference

| Flag                          | Values                                                                            | Notes                            |
| ----------------------------- | --------------------------------------------------------------------------------- | -------------------------------- |
| `--metric`                    | `requests`, `tokens`, `cost_usd`                                                  | Required                         |
| `--mode`                      | `rate_limit`, `budget`                                                            | Required                         |
| `--limit <n>`                 | Positive integer                                                                  | Required; units match the metric |
| `--window`                    | `minute`, `hour`, `day`, `week`, `month`, `quarter`, `year`, `custom`, `lifetime` | Required                         |
| `--model <name>`              | Model id                                                                          | Omit to apply to the whole key   |
| `--custom-window-seconds <n>` | Positive integer                                                                  | Required when `--window custom`  |
| `--enabled`                   | Flag; default enabled at creation                                                 | —                                |

For a custom window:

```bash
provon api-keys usage-policies create <key-id> \
  --metric cost_usd \
  --mode budget \
  --limit 50 \
  --window custom \
  --custom-window-seconds 86400
```

Update a policy:

```bash
provon api-keys usage-policies update <key-id> <policy-id> \
  --limit 2000 \
  --window day \
  --enabled false
```

`--enabled` accepts `true` or `false`; at least one field must be supplied.

Delete a policy:

```bash
provon api-keys usage-policies delete <key-id> <policy-id>
```

## Troubleshooting

| Symptom                                               | Likely cause                                | Fix                                                      |
| ----------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| `requireProjectId` error                              | No active project                           | `provon project use <id>` or pass `--project <id>`       |
| `HTTP_403` on create/revoke                           | Missing `project:apiKeys:write` permission  | Use an owner/admin session or a key with write access    |
| Key works for `traces list` but not `findings update` | Missing `diagnostics:write`                 | Recreate the key with the required capability            |
| Policy rejects traffic immediately                    | `--limit` too low or wrong `--metric` units | Review with `provon api-keys list` and update the policy |
| `--window custom` rejected                            | Missing `--custom-window-seconds`           | Supply a positive second count                           |
| Plaintext key lost                                    | Only returned at creation                   | Revoke and create a replacement key                      |
