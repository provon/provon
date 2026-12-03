---
description: "MCP discovery explains how a client learns a server's identity, capabilities, and tools, and how Provon gates discovery by target, policy, and publish state."
updated: 2026-12-03
---

# MCP Discovery

Discovery is how an MCP client learns what a server can do before it calls anything. The client
opens a connection, completes the initialization handshake, and asks for the tool catalog. In
Provon, discovery is also a security boundary: the gateway returns only the tools the caller may
read, and only the tools that are published inside that scope.

## Protocol discovery

An MCP client discovers a server over the streamable-HTTP transport:

1. The client connects to the tool gateway URL for one target and sends `initialize`. The response
   carries the protocol version, server capabilities, and server identity.
2. The client sends `notifications/initialized`.
3. The client sends `tools/list`. The response contains tool names, descriptions, and input schemas
   for the tools the caller may discover.
4. The client sends `tools/call` with a tool name and arguments. The gateway re-adjudicates the
   call; discovery does not grant invocation.

The MCP specification also defines a draft `server/discover` request for querying supported
protocol versions, capabilities, and identity before other requests. Provon's tool gateway exposes
the established `initialize` and `tools/list` path; clients should not assume `server/discover` is
available on every deployment.

## One target per connection

Provon does not merge all registered servers into one catalog. The `?mcp=` query parameter selects
the target for the connection: a built-in id such as `duckduckgo`, or a registered federation
server id. Omitting the parameter returns `400 MCP_ID_REQUIRED` before authentication. A client that
needs tools from several servers opens one connection per target.

This is deliberate. Each connection has its own policy boundary, catalog revision, and audit
identity. A merged catalog would hide which upstream a tool belongs to and make one caller's
discovery depend on every server in the project.

## How Provon gates discovery

Three independent checks decide whether a tool appears in `tools/list`:

| Check             | What it decides                                      | Where it is set                                          |
| ----------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| Caller capability | Whether the connection may use the tool gateway      | Project API key with `mcp:invoke`                        |
| Principal policy  | Whether this principal may `read` the target's tools | Access policy on a user or API key                       |
| Publish state     | Whether the tool is eligible to appear               | `published` or `deprecated`; `draft` and `archived` hide |

Federation tools are default-deny: a published tool with no matching allow policy stays hidden.
Hosted tools are pre-approved for an `mcp:invoke` caller unless an explicit deny matches. A deny
always overrides an allow, and a request can only narrow what an allow grants.

Authorization is re-adjudicated on every exchange. A tool returned by `tools/list` is not
automatically callable: `tools/call` re-checks the policy, the publish state, and the current
catalog and policy revisions. Removing an allow policy or moving a tool back to `draft` removes it
from the next discovery result.

## Upstream catalog discovery

Federation servers have a second discovery step, performed by project management rather than by
the MCP client:

1. Register the upstream server and attach a sealed credential.
2. Test the connection to record reachability and authentication posture.
3. Run `provon mcp servers discover <server-id>` to preview the upstream tool catalog without
   writing it.
4. Run `provon mcp servers sync <server-id>` to persist the tools.
5. Publish the tools that should be discoverable.

OpenAPI imports follow the same rule: imported operations start as `draft` and are not discoverable
until published. Catalog sync does not publish tools and does not grant access.

A server that is reachable but not callable — auth posture `missing`, `invalid`, or `revoked` —
still exposes its management catalog. Its tools are simply unavailable to clients until an active
primary credential is tested and promoted.

## Client-side progressive discovery

Large tool catalogs consume context even before the model chooses a tool. A client can apply
progressive discovery: fetch the catalog with `tools/list`, keep the definitions out of the model
context, expose a small search or load meta-tool, and inject only the tools the model selects.

Provon supports this pattern by narrowing `tools/list` through policy and publish state, but it
does not choose which definitions the client injects. That decision stays in the MCP client.

## Failure modes

| Symptom                        | Likely cause                                                                      | Check                                                  |
| ------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `400 MCP_ID_REQUIRED`          | The connection URL has no `?mcp=` target                                          | Add a built-in id or a registered server id            |
| `401 UNAUTHORIZED`             | The caller is not a project API key, or the key is invalid                        | Use an API key with `mcp:invoke`                       |
| `403 FORBIDDEN`                | The caller cannot be placed in the project                                        | Check key scope and project membership                 |
| Empty `tools/list`             | No allow policy, a deny, all tools `draft` or `archived`, or the target is paused | Review policy, publish state, and server state         |
| Tool listed, call denied       | The allow policy grants read but not invoke, or the catalog changed               | Re-check policy actions and revisions                  |
| Upstream tools missing on sync | Auth posture is not active, the upstream is unreachable, or discovery was empty   | Test the connection and inspect authentication posture |

## Verification

- `provon mcp servers test <server-id>` reports the expected reachability and auth posture.
- `provon mcp servers discover <server-id>` previews the upstream tools without writing the
  catalog.
- `provon mcp servers sync <server-id>` persists the catalog.
- `provon mcp tools list <server-id>` shows the expected publish states.
- A client `initialize` succeeds and `tools/list` returns only the tools allowed for that
  principal.
