---
description: REST reference for model price catalogs and organization overrides — list and match, custom definitions, pricing tiers and conditions, USD units, cost breakdown, and the read-only price feed.
updated: 2026-12-31
---

# Model Pricing API

Resolves model identifiers to token prices and manages organization-specific overrides shared by
every project in the organization. Provon uses the resolved definition to calculate Gateway and
telemetry cost fields.

Public routes accept an API key; the default key includes `model-pricing:read`. A project-scoped
key derives its project automatically; an organization key supplies a project target
(`x-provon-project-id` header or the project-qualified path).

| Capability            | Access                                                   |
| --------------------- | -------------------------------------------------------- |
| `model-pricing:read`  | List resolved prices and test model matching             |
| `model-pricing:write` | Create, update, reset, and delete organization overrides |

Signed-in Workbench calls use `/v1/organizations/:organizationId/model-prices...` with
`organization:read` / `organization:update`. The project-qualified twin
(`/v1/projects/:projectId/model-prices...`) operates on the owning organization with `project:update`
for writes.

## Route map

Public key routes are shown; organization routes replace the prefix with
`/organizations/:organizationId`, and project-qualified routes with `/projects/:projectId`.

| Method   | Path                                   | Purpose                                                        |
| -------- | -------------------------------------- | -------------------------------------------------------------- |
| `GET`    | `/model-prices`                        | List defaults plus organization-resolved prices                |
| `GET`    | `/model-price-matches`                 | Resolve one model/provider pair                                |
| `POST`   | `/model-prices`                        | Create or replace an organization definition (`201 { model }`) |
| `PATCH`  | `/model-prices/:modelPriceId`          | Update one organization definition (`{ model }`)               |
| `DELETE` | `/model-prices/:modelPriceId/override` | Reset an overridden default (`{ ok: true }`)                   |
| `DELETE` | `/model-prices/:modelPriceId`          | Delete an organization-custom definition (`{ ok: true }`)      |

> [!NOTE]
> **Units.** API prices are **USD per token as floating-point numbers** — `$0.25 / 1M` input
> tokens is `0.00000025` (`2.5e-7`). Persistence stores exact **integer USD nanos**
> (`1 USD = 1e9 nanos`) and converts at the boundary; the read-only price feed emits **USD per 1M
> tokens**.

## List resolved prices

```http
GET /v1/model-prices
Authorization: Bearer <PROVON_API_KEY>
```

The list is already resolved for the organization: an organization override replaces or extends
its base definition before the response is returned.

```json
{
  "models": [
    {
      "id": "catalog_openai_gpt_5_mini",
      "modelId": "gpt-5-mini",
      "providerId": null,
      "catalogId": "openai/gpt-5-mini",
      "baseModelPriceId": null,
      "pricingTiers": [
        {
          "id": "catalog_openai_gpt_5_mini_tier_default",
          "name": "Provon",
          "isDefault": true,
          "priority": 0,
          "conditions": [],
          "prices": { "input": 2.5e-7, "output": 2e-6 }
        }
      ],
      "source": "default"
    }
  ]
}
```

The shipped catalog is the sole authority for cost fields written into telemetry; provider list
prices on upstream vendor pages are not guaranteed to match. It is a market-price reference for cost
attribution, not the menu of official `provon/*` models.

## Match a model

```http
GET /v1/model-price-matches?providerId=openai&model=gpt-5-mini
```

```json
{
  "match": {
    "model": {
      "id": "catalog_openai_gpt_5_mini",
      "modelId": "gpt-5-mini",
      "providerId": null,
      "catalogId": "openai/gpt-5-mini"
    },
    "pricingTier": { "id": "catalog_openai_gpt_5_mini_tier_default", "name": "Provon" },
    "source": "default"
  }
}
```

`match` is `null` when nothing matches. `model` is required (`400 BAD_REQUEST`). A qualified value
such as `custom/gpt-5-mini` supplies both provider and model ID; otherwise the optional
`providerId` query parameter supplies the provider.

## Create a custom definition

```bash
curl -X POST "$PROVON_API_URL/model-prices" \
  -H "Authorization: Bearer $PROVON_API_KEY" -H "Content-Type: application/json" \
  -d '{
    "providerId": "acme",
    "modelId": "acme-reasoner-v2",
    "pricingTiers": [{
      "id": "standard", "name": "Standard", "isDefault": true, "priority": 0,
      "conditions": [],
      "prices": {
        "input": 8e-7, "output": 3.2e-6, "output_reasoning": 3.2e-6,
        "input_cache_read": 8e-8, "input_cache_creation": 1e-6
      }
    }]
  }'
```

Validation: `modelId` is required, unqualified, and must not contain `/`; `providerId` must not
contain `/`, is required for organization-custom prices (no `baseModelPriceId`), and scopes the
price to one Gateway provider (IDs normalize case-insensitively). `pricingTiers` is a non-empty
array; each tier needs a `prices` object of non-negative finite numbers (invalid/negative entries
are dropped).

### Canonical price keys

| Bucket                 | Canonical key          | Accepted aliases                                                  |
| ---------------------- | ---------------------- | ----------------------------------------------------------------- |
| Input                  | `input`                | `input_tokens`, `prompt_token_count`, `promptTokenCount`          |
| Output                 | `output`               | `output_tokens`, `candidates_token_count`, `candidatesTokenCount` |
| Reasoning output       | `output_reasoning`     | `reasoning_output_tokens`, `thoughts_token_count`                 |
| Cache read (hit)       | `input_cache_read`     | `cache_read_input_tokens`, `input_cached_tokens`                  |
| Cache creation (write) | `input_cache_creation` | `cache_creation_input_tokens`, `cache_creation_input`             |

Additional non-negative numeric keys are preserved for provider-specific usage detail. The runtime
catalog in `packages/model-pricing/src/catalog/` is the source of truth; the examples here are
illustrative. A created organization-custom definition carries `source: "org_custom"` and returns
`201 { "model": ... }`.

## Pricing tiers

Use tiers when price depends on a usage detail such as context length:

```json
{
  "id": "long-context",
  "name": "Long context",
  "isDefault": false,
  "priority": 100,
  "conditions": [{ "usageDetailPattern": "input_tokens", "operator": "gte", "value": 200000 }],
  "prices": { "input": 1.6e-6, "output": 6.4e-6 }
}
```

| Condition field      | Rules                                                    |
| -------------------- | -------------------------------------------------------- |
| `usageDetailPattern` | Required usage-detail key to test                        |
| `operator`           | `gt` · `gte` · `lt` · `lte` · `eq` · `neq`               |
| `value`              | Required number                                          |
| `caseSensitive`      | Optional boolean (defaults to case-insensitive matching) |

Non-default tiers evaluate from the smallest `priority` number to the largest; mark one tier as the
default fallback.

## Override and reset

Override an existing default by creating an organization definition with `baseModelPriceId` set to
the default definition ID. The returned `source` distinguishes the three definition kinds:

| `source`       | Meaning                                                         |
| -------------- | --------------------------------------------------------------- |
| `default`      | Built-in catalog price, unchanged by the organization           |
| `org_override` | Organization overlay on top of a catalog `default` price        |
| `org_custom`   | Standalone organization price not attached to a catalog default |

`PATCH /model-prices/:modelPriceId` uses the same complete shape as creation: `modelId` and a
non-empty `pricingTiers` array are required; `providerId` is required for organization-custom prices
and remains `null` for overrides of an unscoped default price.

- Reset an override to its default: `DELETE /model-prices/:modelPriceId/override`
- Delete an organization-custom definition: `DELETE /model-prices/:modelPriceId`

Both return `{ "ok": true }`.

## Cost resolution

```mermaid
flowchart LR
  A["Usage attributes"] --> B["Parse provider + model"]
  B --> C{"Exact provider price?"}
  C -->|yes| D["Provider-scoped tier"]
  C -->|no| E["Unscoped model default"]
  D --> F["Match conditions by priority"]
  E --> F
  F --> G["Multiply buckets by unit prices"]
  G --> H["Write breakdown to telemetry"]
```

Order: parse the observed provider/model → exact provider-scoped price → unscoped default for the
model ID → highest-priority tier whose conditions match usage → multiply each normalized bucket by
its unit price → write model, tier, source, and breakdown into normalized telemetry. If no model or
required price key matches, the corresponding cost stays `null`; Provon never invents a zero cost for
unknown pricing. Explicit caller-supplied cost attributes bypass catalog calculation and set
`pricing_source: "provided"` (see [attribute cost keys](./tracing-attributes.md#usage-and-cost)).

### Written cost breakdown

All `*_cost_usd` fields are USD:

| Field                                   | Meaning                                                        |
| --------------------------------------- | -------------------------------------------------------------- |
| `input_cost_usd`                        | Non-cached input tokens × input price                          |
| `output_cost_usd`                       | Output tokens × output price (reasoning carved out separately) |
| `reasoning_output_cost_usd`             | Reasoning tokens × reasoning price, when priced                |
| `cache_creation_input_cost_usd`         | Cache-write tokens × cache-creation price                      |
| `cache_read_input_cost_usd`             | Cache-hit tokens × cache-read price                            |
| `total_cost_usd`                        | Sum of the above, or `null` when no bucket priced              |
| `cost_details`                          | Per-bucket resolved amounts as a key/number map                |
| `model_price_id` / `matched_model_name` | Resolved definition and model ID                               |
| `pricing_tier_id` / `pricing_tier_name` | Matched tier                                                   |
| `pricing_source`                        | `default` · `custom` · `provided` · `unmatched`                |

## Read-only price feed

For static sites, docs, and build-time consumption, `buildPriceFeed()` in
`packages/model-pricing/src/price-feed.ts` reads the same `MODEL_PRICES` catalog and emits a
normalized per-1M-USD feed with no network call:

```ts
import { buildPriceFeed } from '@provon/model-pricing/price-feed';

const feed = buildPriceFeed();
feed.version; // deterministic 16-hex FNV-1a hash of the prices
feed.source; // "provon-catalog" — market-price reference for trace cost annotation
feed.models; // [{ modelPriceId, modelId, providerId, catalogId, label, defaultRates, conditionalTiers }]
```

Feed conventions:

- **Rates are USD per 1,000,000 tokens**, not per token. An unpriced bucket is `null`
  (unavailable), never `0`.
- Canonical buckets in `defaultRates` / `conditionalTiers[].rates`: `input`, `output`,
  `output_reasoning`, `input_cache_read`, `input_cache_creation`. Runtime aliases
  (`prompt_token_count`, `candidates_token_count`, `cache_read_input_tokens`, etc.) fold into them.
- Conditional tiers preserve their `conditions` (e.g. context-length thresholds) so consumers do not
  mistake them for a flat universal rate.
- The feed describes market catalog prices used to annotate trace costs, not the curated official
  `provon/*` model menu; official rates live on the [models page](https://provon.dev/models).

CLI inspection requires no secret or auth:

```bash
node scripts/gateway/export-price-feed.ts --out feed.json   # omit --out for stdout
```

## Errors

| Status | Code                              | Meaning                                                                               |
| ------ | --------------------------------- | ------------------------------------------------------------------------------------- |
| `400`  | `BAD_REQUEST`                     | Missing model/provider ID, invalid JSON, tier, condition, or `modelId` containing `/` |
| `401`  | `UNAUTHORIZED`                    | Missing or invalid API key                                                            |
| `403`  | `FORBIDDEN`                       | Key lacks `model-pricing:read` or `model-pricing:write`                               |
| `404`  | `NOT_FOUND`                       | Target definition does not exist                                                      |
| `501`  | `MODEL_PRICING_STORE_UNAVAILABLE` | Runtime supports reads but has no pricing store for writes                            |

## Related

- [Tracing attribute reference · Usage and cost](./tracing-attributes.md#usage-and-cost)
- [Trace Read API](./traces.md) · [Workspace API](./workspace.md) · [API overview](./index.md)
