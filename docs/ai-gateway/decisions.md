# Decision Models

Decision models answer typed questions about a `state` with calibrated probabilities instead of
generating text. One request can ask several named questions, and the answers come back under the
same names with probabilities and confidence. They are useful for classification, routing, scoring,
yes/no gates, and extraction.

Provon routes decision requests through the AI Gateway so project API keys, provider keys, routing,
retries, usage limits, trace capture, and token metering apply the same way they do to chat calls.

## Endpoint

```text
POST /v1/decisions
POST /v1/systemone   # alias for the TypeSafe System One API
```

The request and response follow the [TypeSafe System One API](https://docs.typesafe.ai/api). The
Gateway adds only one thing: the `model` field addresses a Gateway model id such as
`liquid/d1.2`, and the Gateway forwards the provider's native model id upstream.

```bash
curl "$PROVON_GATEWAY_URL/decisions" \
  -H "Authorization: Bearer $PROVON_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "liquid/d1.2",
    "state": "Help! My payouts have been failing for 3 days.",
    "questions": {
      "department": {
        "type": "choice",
        "instructions": "Which team should handle this?",
        "criteria": {
          "billing": "Payments, invoicing, refunds",
          "technical": "Bugs, outages, integrations",
          "sales": "Pricing, upgrades, new accounts"
        }
      },
      "is_urgent": {
        "type": "noul",
        "instructions": "Does this convey urgency?"
      }
    }
  }'
```

```json
{
  "model": "d1.2",
  "answers": {
    "department": {
      "type": "choice",
      "choice": "technical",
      "probabilities": { "billing": 0.31, "technical": 0.67, "sales": 0.02 },
      "confidence": 0.5
    },
    "is_urgent": { "type": "noul", "noul": 0.95 }
  },
  "usage": { "input_tokens": 912, "output_tokens": 0 }
}
```

Supported question types depend on the model. SubQ Snap, Liquid AI, Fastino, and Typesafe support
`noul`, `choice`, and `score`. Liquid also accepts text, number, date, spans, and box answers over the
same endpoint; send those question shapes through the JSON request body.

## Providers and model ids

| Provider  | Provider id | Gateway model ids                             | Upstream model ids                  |
| --------- | ----------- | --------------------------------------------- | ----------------------------------- |
| Liquid AI | `liquid`    | `liquid/d1.2`, `liquid/d1.2-ultra`            | `d1.2`, `d1.2-ultra`                |
| Fastino   | `fastino`   | `fastino/glide`                               | `fastino/glide`                     |
| Typesafe  | `typesafe`  | `typesafe/jev-latest`                         | `jev-latest`                        |
| SubQ      | `subq`      | `subq/subq-snap-1.2`, `subq/subq-snap-latest` | `subq-snap-1.2`, `subq-snap-latest` |

Unqualified model names are also accepted when they are unambiguous: `d1.2`, `d1.2-ultra`, `glide`,
`jev-latest`, `subq-snap-1.2`, and `subq-snap-latest` resolve to the provider that owns them.

## Connect a provider

1. Open **Providers** → **Decision models** and choose Liquid AI, Fastino, Typesafe, or SubQ.
2. Create a provider key with that provider's API key. Keep the default endpoint.
3. Leave the model mapping on **All** to expose the decision models in the catalog, or choose
   **Specific** and add the decision models with the `decisions` endpoint.
4. Run a decision from the Playground, or call `/v1/decisions` with a project API key.

A provider key that maps only chat models cannot serve decision requests; add the decision model to
its model mapping first.

## Custom SystemOne-compatible provider

Projects can connect their own SystemOne-compatible decision endpoint the same way they configure
a custom OpenAI-compatible provider:

1. Open **Providers** → **Decision models** and choose **SystemOne-compatible**.
2. Enter a project provider id, such as `my-decisions`.
3. Choose a **Base URL** (the Gateway appends `/v1/systemone`) or an **Exact URL**.
4. Choose bearer, custom-header, or no authentication and enter the API key.
5. Optionally test the endpoint with an upstream model id.
6. Add model mappings on the provider page. A mapping exposes a public Gateway model id such as
   `my-decisions/router` and forwards the mapped upstream model id to the endpoint.

Custom SystemOne-compatible providers only expose the `decisions` endpoint. They do not route
chat, embeddings, or other OpenAI endpoint families.

## Behavior

- **Non-streaming.** Decision requests return one JSON response. `stream` is not supported.
- **Upstream validation is transparent.** Invalid question shapes return the provider's `422`
  response envelope.
- **Usage.** `usage.input_tokens` and `usage.output_tokens` feed token metering and trace evidence.
  Output tokens are typically `0`.
- **Routing.** Project routing, provider fallback, retries, circuit breakers, and usage limits apply
  to decision requests.
- **Trace capture.** Decision requests appear as Gateway traces with provider, model, latency, and
  token usage.
- **Guardrails.** Content guardrails evaluate chat messages and completions; they do not inspect
  decision `state` or answers yet. Decision requests skip content guardrail evaluation rather than
  failing closed. In the other direction, the injection, content-safety, and semantic model checks,
  and the findings reviewer, can use a decision model as their checker; an omitted checker model
  resolves to the project's decision model.
- **Pricing.** Decision models bill input tokens only; output is free. The default price catalog
  carries input rates for `d1.2` ($0.02/M), `d1.2-ultra` ($0.042/M), `glide` ($0.04/M),
  `jev-latest` / `jev-1.14.0` ($0.042/M), and `subq-snap-1.2` / `subq-snap-latest` ($0.04/M), so
  trace and usage cost attribution resolves their token costs.
- **Request size.** The Gateway's JSON body limit is 4 MB. Liquid accepts up to 4.5 MB; requests
  above the Gateway limit are rejected before reaching the provider.
- **Media.** The Workbench form edits text questions only. Provider-specific fields such as images,
  audio, or assets can be sent from the Playground JSON editor or directly over HTTP.

## SDK compatibility

The `POST /v1/systemone` alias accepts the official TypeSafe SDKs. Point the SDK base URL at the
Gateway and keep the Gateway model id in the request.

```python
from typesafe_sdk import TypeSafeClient

client = TypeSafeClient(
    api_key=PROVON_PROJECT_API_KEY,
    base_url="https://<your-gateway-origin>/gateway",
    model="liquid/d1.2",
)
```

The TypeSafe JavaScript SDK also works; set `compression: false` when the SDK would send
zstd-compressed request bodies, because the Gateway forwards bodies without decompressing them.

## Try it in the Playground

The Workbench Playground has a **Decision** mode that loads typed examples, edits the request as a
form or raw JSON, and renders the answer distribution and confidence. It runs through the same
Gateway path as production decision calls. See [Playground API](./../api/playground.md).
