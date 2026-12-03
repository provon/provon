# Work Items Domain

## Owns

- Provider-neutral repair handoff and work-item contracts linked to persisted Findings.
- Work-item policy, store port, application service, creation claims, retries, replacement, and synchronization semantics.
- Lifecycle mapping between Finding resolution state and external work status.

## Boundaries

- This domain starts after a Finding has been persisted; it never consumes DiagnosticSignal or FindingCandidate directly.
- FindingCandidate generation belongs in `diagnosis/finding-candidates/`; Finding identity and persistence belong in `findings/`.
- Do not analyze trajectories, run detectors or Review, alter causal adjudication, or influence diagnosis outcome and candidate tiering.
- Store interfaces remain persistence-neutral, and provider API clients belong in runtime/API composition layers.
- Synchronization must be idempotent and preserve the persisted Finding as the diagnostics source of truth.
- External work-item state may update Finding review/resolution lifecycle through explicit application services, never by feeding back into diagnosis.

## Changes

- Keep provider-specific identifiers and status mapping behind provider-neutral contracts.
- Test create/update/close, retry, claim expiry, replacement, and idempotency behavior next to the owning service or policy module.
- Coordinate changes with API and persistence adapters.
