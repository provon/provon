# Guardrails and Cost Policies

This example sends a deliberately risky OpenAI-compatible chat request through
the Provon Gateway. Use it to exercise request preflight, token and cost
budgets, message and history limits, and guardrails for PII, secret-like text,
and repeated tool-loop behavior.

The example does not create usage policies or guardrail policies. Configure
those in Provon Workspace first, then run the script to produce a request that
can be audited, allowed, or blocked by the policies you configured.

## What This Demonstrates

- Request preflight on the Gateway hot path before model execution.
- Token and estimated cost checks before a long context reaches the provider.
- Message count, history length, and repeated text checks for agent loops.
- Detection or audit of PII-like text and fake secret-like strings.
- Evidence capture for blocked or audited requests in Workspace.

## Prerequisites

1. Start Provon with the Gateway enabled.
2. In Provon Workspace, configure a usage policy and guardrail policy for the
   project or route you want to test.
3. Make sure your policy can observe the risks represented in
   `payloads/risky-chat.json`, such as long context, repeated tool-loop text,
   PII-like content, and fake secret-like strings.
4. If your Gateway requires authentication, export `PROVON_API_KEY`.

The script defaults to:

```sh
http://127.0.0.1:3000/gateway/v1/chat/completions
```

Override the Gateway base URL when needed:

```sh
export PROVON_GATEWAY_BASE_URL=http://127.0.0.1:3000/gateway/v1
```

If your Gateway route expects a different model name, edit the `model` field in
`payloads/risky-chat.json` before sending the request.

## Run

From this directory:

```sh
PROVON_API_KEY=provon_example_key_123 \
scripts/send-risky-chat.sh
```

Or without authentication, if your local Gateway allows it:

```sh
scripts/send-risky-chat.sh
```

Use a different payload file:

```sh
PROVON_PAYLOAD_FILE=payloads/risky-chat.json \
scripts/send-risky-chat.sh
```

The script prints the HTTP response headers and body. A successful request may
return a model response, while a blocked request should return the Gateway
policy response configured in your workspace.

## Inspect Evidence

After running the script, open Provon Workspace and inspect:

- Gateway requests for request status, route, model, and usage metadata.
- Traces for the request timeline and policy decision context.
- Guardrails for block, audit, and evidence details.

The payload uses only fake/example sensitive values. Do not place real secrets,
customer data, or production credentials in example payloads.

## Verify

```sh
sh -n scripts/send-risky-chat.sh
test -f payloads/risky-chat.json
test -f README.md
```
