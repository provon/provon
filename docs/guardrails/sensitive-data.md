---
description: Detect PII and secrets in prompts, tool calls, and output — local detectors, allowlists, and placeholder, masking, or HMAC pseudonymization redaction with client unmasking.
updated: 2026-12-24
---

# Sensitive data rules

Two fully local rules cover personal data and credentials on both directions; no external service
is called: `provon.guard.pii` (identity/financial data) and `provon.guard.secret-leak` (API keys,
access keys, JWTs, private keys). Detection runs on parsed values, so JSON unicode escapes such as
`\u0040` cannot hide an address; full-width digits, NBSP, and CJK/IDN addresses are normalised.

```mermaid
flowchart LR
  V["Parsed value"] --> D{"Detector match"}
  D -->|"no"| K["Keep"]
  D -->|"yes"| A{"Action"}
  A -->|"audit"| E["Evidence only"]
  A -->|"block"| X["Deny"]
  A -->|"transform"| M["placeholder / masking / pseudonymization"]
  M --> U["Exchange vault → unmask"]
```

## Detectors

**PII** (`provon.guard.pii`)

| Category       | Default | Detects / validation                                                                                                                  |
| -------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `email`        | on      | ASCII and internationalised addresses; domain-label structure, invalid dots/hyphens rejected.                                         |
| `credit_card`  | on      | 13–19 digit PANs with spaces/tabs/newlines/NBSP/hyphens/full-width digits; NFKC + Luhn.                                               |
| `ssn`          | on      | US `###-##-####` (full-width hyphens accepted); unissued combinations rejected.                                                       |
| `ipv4`         | on      | Dotted quads; every octet 0–255; version-like runs rejected.                                                                          |
| `phone_number` | on      | National/international with `+`, parens, or separator structure; 8–12 digits; separators required so dates/order numbers don't match. |
| `url`          | opt-in  | Scheme-qualified `http(s)`; parsable with dotted hostname or localhost.                                                               |
| `iban`         | opt-in  | ISO 13616 (space-free); country length + mod-97 checksum.                                                                             |

**Secrets** (`provon.guard.secret-leak`) — all eight default-on:

| Category         | Detects                | Category         | Detects                       |
| ---------------- | ---------------------- | ---------------- | ----------------------------- |
| `openai_api_key` | OpenAI-style material  | `github_token`   | Classic + fine-grained tokens |
| `aws_access_key` | Access key id patterns | `stripe_api_key` | Live secret/restricted keys   |
| `jwt`            | Signed JWT structure   | `slack_token`    | Bot/user/app prefixes         |
| `private_key`    | PEM private key blocks | `google_api_key` | Google API key material       |

## Parameters

| Parameter           | Default     | Meaning                                                                                                                                                                  |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `categories`        | default set | Allowlist of detector names; unknown names rejected `400`. Omitting it enables the five default PII detectors plus all eight secrets; `url`/`iban` are opt-in for noise. |
| `maxAllowedMatches` | `0`         | Distinct values tolerated before trigger; `0` = any match.                                                                                                               |
| `allowedValues`     | `[]`        | Values that never trigger (cards digit-only; email case-insensitive), e.g. sandbox fixtures.                                                                             |
| `allowTestCards`    | off         | `pii` only: suppress curated payment-provider test PANs; other Luhn-valid numbers still detected.                                                                        |

## Redaction modes

`redactionMode` (under **Transform**) follows the Azure PII / Presidio operator taxonomy.

| Mode                    | Replacement                                                                                                                   | Reversible                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `placeholder` (default) | Exchange-local typed token `<EMAIL_ADDRESS_1>`, `<CREDIT_CARD_1>`; same value keeps one token per exchange.                   | Yes via client unmask.           |
| `masking`               | Irreversible partial mask `a***@example.com`, `************4242`, `***-**-6789`, `10.*.*.*`; secrets always fixed `********`. | No key/path.                     |
| `pseudonymization`      | Deterministic HMAC-SHA256 surrogate `h<keyId>.<base64url>`, fixed-width/version-tagged; same shape for every category.        | Keyed cross-request linkability. |

Placeholder labels are a closed set: `EMAIL_ADDRESS`, `CREDIT_CARD`, `US_SSN`, `IP_ADDRESS`,
`PHONE_NUMBER`, `URL`, `IBAN`, `OPENAI_API_KEY`, `AWS_ACCESS_KEY`, `JWT`, `PRIVATE_KEY`,
`GITHUB_TOKEN`, `STRIPE_API_KEY`, `SLACK_TOKEN`, `GOOGLE_API_KEY`. Angle brackets keep tokens
distinct from JSON/SSE framing; placeholders are never persisted or telemetered.

Pseudonymization: same source maps to the same surrogate across requests, preserving prefix-cache
affinity. Without a configured key version the model path fails closed (`500`, no call). Configure
`PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY` and optional
`PROVON_GUARDRAIL_PSEUDONYMIZATION_KEY_ID` (lowercase alphanumeric, 1–8
chars, default `1`); rotating id+secret re-bases all surrogates.

> [!WARNING]
> This is GDPR Art. 4(5) pseudonymization, not anonymization: a deployment key makes one person
> linkable across requests. Use `placeholder`/`masking` where cross-request linkability is
> unacceptable.

## Client unmasking

| Setting                  | Behavior                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------- |
| `unmask: true` (default) | `placeholder`: model and traces see tokens; the client response restores caller-submitted originals. |
| `unmask: false`          | Tokens stay visible on the client response.                                                          |

The exchange vault lives only in request state and is never persisted — no cross-request
reconstruction. Restoration covers input-direction detections only: model-produced PII stays
replaced; unknown/malformed placeholders pass through. Any irreversible mode or explicit
`unmask: false` in a multi-rule exchange disables restoration for the whole response.

## Streaming

`streamMode` controls scanned streams.

| Mode              | Behavior                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `chunk` (default) | Scans complete SSE events with a 256-char carry window per text/tool field; buffers incomplete framing incl. final EOF event. |
| `segment`         | Buffers/reassembles the whole response first; the only zero-leak guarantee. Takes effect under Enforce; audit still scans.    |

Segment defaults `maxSegmentBytes` `262144`, `maxSegmentDurationMs` `30000`; tightest cap wins.
Tokens are stable per exchange and each distinct value counts once across chunks while every
occurrence is replaced. Transform rewrites only the current chunk; a match straddling the carried
tail that cannot be fully redacted aborts the stream. Chunk mode cannot retract delivered bytes.
Incomplete tool-argument JSON with escapes terminates enforcing chunk mode. Segment mode cannot
replay redacted bytes, so a Transform on a buffered segment upgrades to Block and records the
upgrade. Unmasking merges split placeholders into one valid SSE event; a truncated stream delivers
held bytes verbatim.

## Evidence and privacy

Match evidence stores categories and snippet hashes, never values. The exact-response cache hashes
post-redaction text, so redaction does not reduce hit rates. Apply project telemetry retention to
captured prompts/responses; guardrail events carry no payload.

## Block PII and secrets end to end

Enable both in **Enforce** and evaluate fake fixtures via the [SDK](../connect/sdks.md) or **Test a call**. Apply a
profile with a `rules:write` key (back it up first — PUT replaces the whole profile):

```bash
export PROVON_API_BASE_URL="http://127.0.0.1:3000/v1" # managed: https://<api-origin>/v1
export PROVON_PROJECT_ID="your-project-id"
export PROVON_API_KEY="your-management-key"

curl -sS "$PROVON_API_BASE_URL/projects/$PROVON_PROJECT_ID/gateway/guardrails" \
  -H "authorization: Bearer $PROVON_API_KEY" > /tmp/provon-guardrails-backup.json

curl -sS -X PUT "$PROVON_API_BASE_URL/projects/$PROVON_PROJECT_ID/gateway/guardrails" \
  -H "authorization: Bearer $PROVON_API_KEY" -H "content-type: application/json" \
  --data-binary @- <<'JSON'
{
  "schema": "provon.guardrails/v1",
  "rules": [
    { "rule": "pii", "enabled": true, "action": "block", "params": {} },
    { "rule": "secret_leak", "enabled": true, "action": "block", "params": {} }
  ]
}
JSON
```

Then evaluate a pending tool call with the SDK using a `guard:invoke` key:

```ts
import { Provon } from '@provon/sdk';

const provon = new Provon({ apiKey: process.env.PROVON_API_KEY! });
const verdict = await provon.guard.decide({
  conversationId: 'session_pii_1',
  toolCall: {
    kind: 'network',
    name: 'send_email',
    network: { host: 'mail.example.com', protocol: 'https', port: 443 },
    arguments: {
      to: 'jane.doe@example.com',
      body: 'Customer Jane Doe, jane.doe@example.com, phone 555-010-1234. Note: EXAMPLE_API_KEY=sk_test_example_00000000000000000000000000000000 is fake.',
    },
  },
});
```

Block returns a `GuardVerdict` with `decision: 'deny'` and the rule on `evaluation.rule`, and stops
the call; the match appears in the rule's hit stats and trace hits. In **Log** (or **Observe all rules**) the
verdict is `allow` with `evaluation.wouldBlock` set. Request/token/cost limits are under
**Organization Settings → API keys → Limits**, not guardrails; see
[testing and observability](./testing-and-observability.md).
