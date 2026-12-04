# Guardrails And Cost Policies

This example sends a deliberately risky OpenAI-compatible chat request through
the Provon Gateway. With the included guardrail profile applied, the request is
blocked before it reaches the provider. It also shows where to configure usage
limits for token and cost budgets.

All sensitive values in the payload are fake and use reserved example domains.

## What This Demonstrates

- Request preflight on the Gateway hot path before model execution.
- PII and secret detection applied to the request messages.
- A blocked request with Gateway policy evidence in Workspace.
- Where to add request, token, and cost limits for a project API key.

## Prerequisites

- Provon is running with the Gateway enabled.
- A project API key with `gateway:invoke` for sending the request.
- A credential with `gateway:manage` for applying the guardrail profile. A
  browser session from `provon auth login` also works.
- `curl` and `jq` are installed.
- `PROVON_CHAT_MODEL` (or `PROVON_MODEL`) points at an enabled chat model.

## 1. Apply The Guardrail Profile

The included `guardrails.json` enables PII and secret blocking in Enforce mode.

> `provon gateway guardrails update` replaces the whole profile. Export the
> current profile first if you need to restore it.

```sh
export PROVON_PROJECT_ID=your-project-id

provon auth login
provon project use "$PROVON_PROJECT_ID"
provon gateway guardrails get > /tmp/provon-guardrails-backup.json

./scripts/apply-profile.sh
```

The script prints the saved profile. It should show `mode: enforce` with `pii`
and `secret_leak` rules.

## 2. Send The Risky Request

```sh
export PROVON_API_KEY=your-project-api-key
export PROVON_CHAT_MODEL=your-configured-chat-model

./scripts/send-risky-chat.sh
```

In Enforce mode the Gateway returns `HTTP 409` with
`PROVON_GATEWAY_GUARD_TRIGGERED`, and the request does not reach the provider.

To inspect the match without blocking, switch to Audit first:

```sh
provon gateway guardrails set-mode audit
./scripts/send-risky-chat.sh
```

In Audit mode the request proceeds to the model and the match is recorded in
Workspace Guardrails.

## 3. Inspect Evidence

Open Provon Workspace and inspect:

- Gateway requests for request status, route, model, and usage metadata.
- Traces for the request timeline and policy decision context.
- Guardrails for the block or audit evidence.

## Cost And Token Limits

Usage limits are configured per project or per API key, not by a guardrail rule.
In the Workbench:

1. Open **API keys** and expand the project key used by the workload.
2. Under **Limits**, select **Add limit**.
3. Choose a metric (`requests`, `tokens`, or `cost`), a mode (`rate_limit` or
   `budget`), a positive limit, and a window.

A rejected request returns `429` with `rate_limit_exceeded` or
`gateway_budget_exceeded`. This example does not create limits for you because a
lifetime budget would change the key you use for other requests.

## Troubleshooting

| Symptom                           | Fix                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `401` or `403` when sending       | Check `PROVON_API_KEY`; it needs `gateway:invoke`.                                  |
| `403` when applying the profile   | Authenticate with a browser session or a key that has `gateway:manage`.             |
| `200` in Enforce mode             | Confirm the profile was applied and the payload still contains the PII from step 2. |
| `409` but no finding in Workspace | Refresh Guardrails and Traces; evidence is written per request.                     |
| `model is required`               | Export `PROVON_CHAT_MODEL` or `PROVON_MODEL`.                                       |
