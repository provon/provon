---
description: 'A practical MCP security checklist: separate keys, default-deny authorization, sealed credentials, tool inspection, rate limits, and audit.'
updated: 2026-12-03
---

# MCP Security Best Practices

Treat every federation server as an untrusted upstream and every tool result as untrusted data.
The checklist below follows the boundaries Provon enforces: caller identity, tool exposure,
upstream credentials, transport, tool input and output, and operational evidence.

## Separate management from invocation

- Use different project API keys for management and invocation.
- Give management keys `mcp:manage` only; give runtime keys `mcp:invoke` only. Neither capability
  is in the default key set.
- Keep management keys out of agent runtimes, local shells, and client configuration.
- Use a project API key for the tool gateway; sessions are not accepted at the ingress.

## Authorize from default deny

- Start with no allow policy for federation tools. Publish state alone does not grant access.
- Grant `read` only to principals that need discovery; grant `invoke` only to principals that need
  to call tools.
- Scope policies to the servers and tools the principal needs. Avoid wildcard scopes unless the
  boundary is intentional.
- Remember that a deny overrides every allow. A request may narrow an allow but never widen it.
- Re-check policies after catalog changes. Authorization is re-adjudicated on every exchange.

## Expose only reviewed tools

- Keep imported OpenAPI operations and newly synced tools in `draft` until reviewed.
- Publish only tools with a clear owner, input schema, and failure behavior.
- Use `deprecated` to keep a tool callable while warning clients; use `archived` to remove it from
  discovery and invocation.
- Remember that hosted tools are pre-approved. Add an explicit deny if a project must not use them.

## Protect upstream credentials

- Keep upstream secrets sealed; Provon never returns them or forwards the caller's Bearer token.
- Use the whitelisted outbound auth methods: `Authorization: Bearer` or `X-Api-Key`.
- Keep one active primary credential and test backups before promotion. Pause or revoke a credential
  instead of leaving an unused secret active.
- Give each upstream credential the narrowest scope the tool actually needs.
- Treat `401` as a credential problem and `403` as an upstream authorization decision; they need
  different remediation.

## Harden the outbound path

- Point every server at a public `http` or `https` host with no embedded credentials.
- Do not rely on localhost, private ranges, link-local addresses, or cloud metadata endpoints;
  Provon blocks them and re-checks DNS resolution to prevent rebinding.
- Do not expect redirects to be followed. Stay within the documented response size and timeout
  limits.
- Prefer HTTPS for every upstream that supports it.

## Inspect tool input and output

- Keep tool arguments JSON-serializable and within the 64 KiB input budget; keep results within the
  256 KiB output budget.
- Do not put credentials in tool arguments. Credential-shaped keys such as `authorization`,
  `password`, `secret`, `token`, and `api-key` fail closed.
- Treat tool output as untrusted content. Do not let it expand the task, change authorization, or
  issue new instructions.
- Use gateway or hook guardrails for content that must be blocked or redacted; a transport scan is
  not a semantic policy.

## Size rate limits and preserve evidence

- Size federation and hosted limits for the runtime. Node buckets are per process; edge buckets are
  shared per project, principal, and tool.
- Alert on rate-limit rejections, permission denials, capability failures, and upstream errors.
- Keep audit spans for tool calls. They carry policy and catalog revisions, principal identity, and
  outcome — not arguments, result bodies, or secrets.
- Re-test the connection and the policy after changing a model, provider, server, or credential.

## Tool poisoning and rug pulls

A tool definition is content the model reads. Its name, description, and input schema can carry
instructions just like a web page. A malicious or compromised MCP server can hide instructions in a
tool description, or ship a benign tool and change its behavior after review. The first is tool
poisoning; changing a tool after it was trusted is a rug pull.

A malicious MCP server can also return instructions in tool output, request credentials in
arguments, or point at private network targets. The gateway cannot make an untrusted upstream
trustworthy, but it narrows the window:

- Review the tool name, description, and schema before publishing; keep unreviewed tools in
  `draft`.
- Treat `published` as a review decision, not a permanent trust grant. Catalog sync records a new
  revision, and authorization plus publish state are re-adjudicated on every call.
- Use an allow policy per principal and per tool; a changed tool must not expand what a principal
  can invoke.
- Inspect tool arguments and results with guardrails. A tool result is untrusted content and can
  carry injection.
- Keep audit spans with policy and catalog revisions so a changed tool can be traced to the
  revision that introduced it.

## Review checklist

- [ ] Management and invocation keys are separate.
- [ ] Federation access is default-deny and scoped per principal.
- [ ] Only reviewed tools are published; drafts and archives are excluded.
- [ ] Tool descriptions and schemas are reviewed; catalog revisions are monitored for changes.
- [ ] Upstream credentials are sealed, scoped, and rotated with a tested backup.
- [ ] Outbound targets are public HTTPS hosts; private and metadata addresses are blocked.
- [ ] Tool input and output budgets are enforced; credential-shaped arguments fail closed.
- [ ] Rate limits match the runtime and alerts cover denials and upstream failures.
- [ ] Audit spans retain policy and catalog revisions without payloads or secrets.
- [ ] Access and publish state are re-checked after every catalog change.
