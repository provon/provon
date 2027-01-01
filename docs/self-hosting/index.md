---
description: Choose and operate a self-hosted Provon runtime — the Node single-host stack or split Cloudflare Workers — with topology, shared responsibilities, and the production gate.
updated: 2026-12-31
---

# Self-host Provon

Run Provon on infrastructure you control: the Workbench, API, OTLP ingest, and
background jobs ship as one product. Metadata, trace evidence, and stored credentials stay in
your own stores — no hosted Provon management service is required to run the instance.

```mermaid
flowchart TD
  Q{"Where should Provon run?"}
  Q -->|"One VM or container · fastest path"| N["Node runtime<br/>one process, local stores"]
  Q -->|"Independently scaled edge"| C["Cloudflare runtime<br/>Workers + managed services"]
  N --> D["Set secrets and public origins"]
  C --> D
  D --> G["Apply the security boundary"]
  G --> O["Back up, monitor, upgrade"]
```

<CardGrid columns="3">
  <Card title="Choose a runtime" icon="server" href="./node.md" desc="One Node process, or a split Cloudflare deployment."/>
  <Card title="Architecture and data flows" icon="route" href="./architecture.md" desc="Planes, storage boundaries, request paths, and failure modes."/>
  <Card title="Runtime configuration" icon="wrench" href="./configuration.md" desc="Secrets, origins, storage URLs, bindings, and background loops."/>
  <Card title="Security boundary" icon="shield-check" href="./security.md" desc="TLS, credentials, identity policy, egress, and evidence privacy."/>
  <Card title="Operations" icon="radar" href="./operations.md" desc="Health signals, backups, capacity, incidents, and retention."/>
  <Card title="Upgrade a deployment" icon="square-terminal" href="./upgrading.md" desc="Release policy, rollout steps, and rollback limits."/>
</CardGrid>

## Two runtimes, one product model

Both runtimes share the same organization, project, API-key, trace, Rule, Check, and Memory
semantics. Configuration (Rules, Models, Memories, API keys) is organization-owned and shared by
every project in the organization. The choice changes topology and storage responsibility, not the
product model.

| Runtime                       | Choose it when                                           | Operational shape                                                                           |
| ----------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Node](./node.md)             | Shortest path to a private VM, host, or single container | One process serves Workbench, API, OTLP ingest, and local loops                             |
| [Cloudflare](./cloudflare.md) | Ingest and model workloads must scale independently      | Pages, Workers, Queues, D1, KV, R2, Basin Catalog/SQL, Durable Objects, Container warehouse |

```mermaid
flowchart LR
  subgraph Node["Node · single host"]
    direction TB
    NH["Hono app: Workbench + API + OTLP"] --> NL["libSQL ×4 · DuckDB · blobs"]
    NH --> NQ["SQLite queues and in-process loops"]
  end
  subgraph CF["Cloudflare · split"]
    direction TB
    CW["Pages + API/OTLP/Gateway/MCP Workers"] --> CS["D1 · R2 · KV · Queues"]
    CQ["Pipeline · Maintenance"] --> CB["Basin Iceberg + warehouse Container"]
  end
  Owner["You own TLS, secrets, backups, upgrades"] --> Node
  Owner --> CF
```

> [!WARNING]
> Default Node queues and runtime state live in one local data directory. Run **one active Node
> instance** unless you replace the local adapters with shared infrastructure: multiple replicas
> against one metadata database still run independent local queues and schedulers.

## What you operate

Self-hosting transfers these responsibilities to your team:

| Area         | Responsibility                                                              |
| ------------ | --------------------------------------------------------------------------- |
| Availability | Runtime health, restart policy, capacity, queue lag, dependency recovery    |
| Data         | Storage location, backups, restore tests, retention, deletion policy        |
| Security     | TLS, network policy, identity providers, secret custody, API-key rotation   |
| Upgrades     | Release selection, schema baseline, rollout, verification, recovery         |
| Integrations | Provider credentials, OAuth apps, callback URLs, outbound allowlists        |
| Cost         | Compute, storage, telemetry growth, model-provider usage, platform services |

Provon applies organization and project isolation and encrypts stored provider and connector
credentials, but it cannot choose your infrastructure controls, backup policy, or legal data
boundary.

## Recommended order

<Steps>
  <Step title="Read the architecture">
    Map storage, network, and failure boundaries in [Architecture](./architecture.md).
  </Step>
  <Step title="Deploy a runtime">
    Follow [Node](./node.md) for one host or [Cloudflare](./cloudflare.md) for the split topology.
  </Step>
  <Step title="Configure secrets and origins">
    Set `PROVON_AUTH_SECRET`, public origins, storage, and connector values in
    [Configuration](./configuration.md).
  </Step>
  <Step title="Apply the security boundary">
    Complete the [Security](./security.md) checklist before any production traffic.
  </Step>
  <Step title="Prepare operations">
    Define backup, monitoring, and recovery in [Operations](./operations.md); review
    [Upgrading](./upgrading.md) before the first new release.
  </Step>
</Steps>

For a product walkthrough first, use the [Quickstart](../get-started/quickstart.md) and the
[install guide](../get-started/install.md).

## Production gate

> [!IMPORTANT]
> Do not send production evidence until every item below is true:

- Every public endpoint uses HTTPS behind a verified ingress.
- `PROVON_AUTH_SECRET` is explicit, stable, backed up separately, and loaded from a secret manager.
- Metadata, usage aggregates, telemetry, blobs, and runtime state are on durable storage.
- A backup and restore have been exercised end to end.
- Payload capture and retention match the data classification.
- Sign-in, organization/project-scoped API keys, OTLP, and guides context delivery are verified
  separately.
- Queue and background-job failures are monitored and alerted.
- The previous application version and a rollback procedure are available.

## Next

<CardGrid columns="3">
  <Card title="Install paths" icon="rocket" href="../get-started/install.md" desc="Managed, installer, Docker Compose, or source."/>
  <Card title="Connect an agent" icon="plug" href="../connect/agent-hooks.md" desc="Hooks, SDKs, and MCP."/>
  <Card title="Troubleshooting" icon="stethoscope" href="../get-started/troubleshooting.md" desc="Common install and runtime fixes."/>
</CardGrid>
