---
description: Security boundary for self-hosted Provon — TLS and network policy, secrets and encryption, identity and sessions, API-key scopes, SSRF controls, evidence privacy, and runtime-specific hardening.
updated: 2026-12-31
---

# Self-hosting security

Self-hosting changes the trust boundary, not data sensitivity. Provon can receive prompts,
responses, tool arguments/results, documents, user identifiers, provider credentials, and repair
context — treat the deployment as part of the production agent runtime path.

## Define the boundary

```mermaid
flowchart LR
  Internet["Internet"] --> Ingress["TLS ingress<br/>auth + rate limits"]
  Ingress --> Runtime["Provon runtime<br/>Workbench · API · OTLP"]
  Runtime --> Meta["Metadata + encrypted secrets"]
  Runtime --> Tele["Telemetry + blobs"]
  Runtime --> Egress["Egress allowlist"]
  Egress --> Providers["Model providers · IdPs · connectors"]
  Secret["Secret manager"] -.->|"PROVON_AUTH_SECRET + tokens"| Runtime
```

Record these decisions before deployment:

| Question                                         | Decision to record                                         |
| ------------------------------------------------ | ---------------------------------------------------------- |
| Where may metadata, telemetry, and blobs reside? | Region, provider, account, encryption, backup scope        |
| Which payloads may be retained?                  | Prompt, response, tool, retrieval, attachment, logs        |
| Which systems may receive outbound data?         | Model providers, IdPs, connectors, email, telemetry        |
| Who administers the deployment?                  | Infrastructure, organization, project, secret roles        |
| How are workloads isolated?                      | Organization, project, environment, API-key boundary       |
| How is an incident contained?                    | Key rotation, connector disablement, egress block, restore |

Use separate production and non-production stores, secrets, domains, API keys, OAuth apps, and
model-provider credentials.

## Network security

### Inbound

- Terminate TLS before every public Workbench, API, and OTLP endpoint.
- Keep Node bound to loopback or a private interface behind the ingress.
- Expose Cloudflare pipeline, checks, maintenance, and warehouse only through triggers,
  Queues, and Service Bindings.
- Set ingress request-size limits at least compatible with `PROVON_OTLP_MAX_BYTES` (default 10 MiB).
- Preserve streaming and WebSocket upgrades only on paths that require them.
- Rate-limit login, API, and OTLP paths by their distinct traffic characteristics.
- Restrict administrative access with network or identity-aware policy where practical.

### Forwarded hosts

Enable `PROVON_TRUST_PROXY_HEADERS=true` (Node) or `PROVON_AUTH_TRUST_HOST=true` (both
runtimes) only when the trusted ingress overwrites:

```text
X-Forwarded-Proto
X-Forwarded-Host
X-Forwarded-Port
```

Set `PROVON_AUTH_ORIGIN` to the exact public OAuth callback origin. Provon ignores forwarded
origins that do not match it. Never append untrusted client values to forwarding headers.

### Outbound

Create an allowlist for model-provider endpoints, OAuth/SSO providers, Connector APIs, and the
package/Cloudflare endpoints used during build and deployment. An external model receives the
request content sent to it; keeping Provon inside a private network does not change that provider
boundary.

## Credential classes

Keep these separate:

| Credential             | Used by                               | Storage rule                                |
| ---------------------- | ------------------------------------- | ------------------------------------------- |
| `PROVON_AUTH_SECRET`   | Sessions and stored-secret encryption | Secret manager plus protected recovery copy |
| User session           | Workbench browser                     | Secure, HTTP-only cookie policy             |
| Organization API key   | OTLP and API clients across the org   | Workload secret store                       |
| Project-scoped API key | OTLP and API clients for one project  | Workload secret store                       |
| Provider credential    | Server-side model requests            | Encrypted organization metadata             |
| Connector credential   | OAuth and external actions            | Encrypted project metadata                  |
| Deployment API token   | Cloud/infrastructure provisioning     | CI or operator secret store                 |
| Storage credential     | Basin SQL / Catalog access            | Runtime-specific secret binding             |

Never reuse an API key as a provider or Connector credential. Never place credentials in
connector configuration fields, trace attributes, Issue bodies, or application logs.

## Encryption

Provon encrypts stored provider credentials, Connector secrets, and OAuth account tokens with
key material derived from `PROVON_AUTH_SECRET`.

You still own:

- disk/volume encryption for Node storage;
- provider encryption for D1, R2, and backups;
- TLS between clients, ingress, Provon, providers, and connectors;
- secret-manager encryption and access policy;
- deletion of old exports, snapshots, and recovery copies.

> [!WARNING]
> Back up `PROVON_AUTH_SECRET` separately from the encrypted metadata backup, with access
> controls that require both materials for recovery. Losing the secret prevents credential
> recovery; exposing it weakens every encrypted credential in that deployment.

## Identity and sessions

- Prefer an organization-managed OIDC provider for production administration.
- Keep provider email verification enabled (`verified_claim` is the OIDC default).
- Link Google/GitHub identities only from an authenticated Account settings page.
- Use the exact `PROVON_AUTH_ORIGIN`; do not derive callbacks from arbitrary forwarded hosts.
- Use exact `PROVON_WORKBENCH_ORIGINS`; never wildcard origins for credentialed sessions.
- Use a parent cookie domain only for intentional split subdomains.
- Never disable CSRF protection in production.
- Remove users and memberships promptly when access changes; test sign-out and session
  invalidation during the identity rollout.

Email/password remains available when social/enterprise providers are not the sole policy;
include it in access reviews and incident procedures. See
[Authentication](../api/authentication.md).

## API keys

Use one key per application and environment, granting only required capabilities and choosing the
narrowest reach: organization keys reach every project in the organization (and need an explicit
project target on project-attributed routes), while project-scoped keys stay within one project.

- telemetry ingest for exporters;
- telemetry/workspace read only for clients that query it;
- `guard:invoke` for hook and SDK decision calls;
- `rules:read` for inspection; `rules:write` only for automation that configures Rules;
- provider-management capabilities only for administrative automation.

Rotate workload keys independently from provider and Connector credentials. The key is shown
only at creation: create the new key, verify the workload, then revoke the old one.

## Provider and endpoint security

Provider credentials stay server-side; applications authenticate to Provon with API keys. For
custom OpenAI-compatible targets, Provon rejects credentials embedded in URL userinfo,
query strings, or fragments, and rejects non-public upstream hosts. Blocked hostnames include
`localhost`, `.localhost`, `internal`, `.internal`, `metadata`, and `.metadata`, plus loopback,
private, link-local, and reserved IP literals. A non-literal hostname that resolves only to
blocked addresses is rejected as well.

> [!WARNING]
> Do not weaken public endpoint validation to reach a private model. Keep DNS resolution and
> egress controls at the infrastructure layer and use a supported private-network pattern if
> needed.

## Evidence privacy

Minimize evidence before relying on retention:

1. Send stable pseudonymous identifiers instead of names or email addresses.
2. Avoid secrets in span attributes, logs, prompts, and tool outputs.
3. Capture full bodies only when check requires them.
4. Apply source-side redaction before export.
5. Set project retention for telemetry and raw payloads.
6. Verify deletion in telemetry, blobs, exports, and external repair systems.

Filtered capture reduces volume but may remove the causal context check needs. Choose
capture from the check contract, then control exposure via redaction, authorization, and
retention. References: [Tracing attributes](../api/tracing-attributes.md) and
[Production tracing](../tracing/production.md).

## Connector security

- Create separate OAuth applications for login and project Connectors.
- Register exact callback URLs and request only needed scopes.
- Prefer repository-scoped fine-grained credentials where supported.
- Disable a Connector immediately when its external account is compromised.
- Keep repair Issue content free of credentials and unnecessary private payloads.
- Audit external systems: a Provon deletion does not delete copied Issue or message content.

## Runtime-specific boundary

<Tabs group="security-runtime">

<Tab label="Node">

- Run as an unprivileged user (the image uses uid/gid `1001`).
- Make data files readable only by the service identity and backup operator.
- Do not mount the Docker socket.
- Keep package installation and compilation out of the runtime image.
- Patch the host, Node runtime, reverse proxy, and container base image.
- Run one active process per local data directory; send `SIGTERM` and drain before replacement.

</Tab>

<Tab label="Cloudflare">

- Use least-privilege deployment, Basin SQL, and Basin Catalog tokens.
- Keep secrets in Worker secret bindings, not Wrangler TOML.
- Keep the warehouse inaccessible from public `workers.dev` routes (`workers_dev = false`).
- Use Service Bindings for Worker-to-Worker calls.
- Preserve Durable Object migration history.
- Isolate demo/staging resources from production coordinates.
- Review Cloudflare account roles and CI token permissions separately.
- Keep Basin Catalog write tokens separate from read-only Basin SQL tokens.

</Tab>

</Tabs>

## Release gate

<CardGrid columns="2">
  <Card title="Identity and secrets" icon="key" desc="HTTPS and forwarded-host behavior verified; PROVON_AUTH_SECRET stable, backed up, and shared; IdP trust and linking reviewed; keys least-privilege."/>
  <Card title="Data and egress" icon="shield-check" desc="Production/non-production isolation; capture and retention classified; storage encryption and recovery; egress inventoried; token scopes separated."/>
</CardGrid>

- Security logs and credential-rotation procedures have named owners.
- Provider, Connector, deployment, and storage tokens use separate scopes.
- The previous version and a rollback path are ready — [Upgrading](./upgrading.md).
