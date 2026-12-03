# AGENTS.md

## Auth Package Role

`packages/auth` owns Provon's authentication domain: how a caller proves who they are, and what that proof is made of.

It holds:

- `crypto/` — authenticated secret sealing primitives and random-base64/base64url material. Caller domains own credential namespaces and scopes; no vendor knowledge belongs here.
- `identity/uuid-v7.ts` — domain-internal RFC 9562 UUIDv7 (unhyphenated hex) primitive with injectable clock/random source for golden-vector tests. It must **not** be imported by `@provon/meta-store`, `@provon/api`, or any other domain; external callers use the named factories below.
- `credentials/` — password hashing and verification; project API key row-id factory, secret material (plaintext, mask, digest) construction, and bearer extraction.
- `oauth/` — OAuth 2.0 authorization-code-with-PKCE grants for native clients, the grant store port, grant row-id factories, and plaintext authorization-code/access/refresh-token secret factories.
- `email-tokens/` — email verification and password reset: service, repository port (including the email-token row-id factory), delivery port, commands.
- `users/` — account identity contracts and the `mintAuthUserId` factory; settings contracts.
- `paths.ts` — the auth URL path contract used by both the server and the Workbench.
- `resolver.ts` — the `AuthResolver` port and its unauthenticated/single-tenant implementations.

## Identity Minting Policy

Every real auth identity — account user id, project API key row id, email-token row id, OAuth grant row id, and native token plaintexts — is constructed here, next to the port that consumes it. Persistence adapters (`@provon/meta-store`) receive an already-minted id through the port input and never assemble a prefix themselves; HTTP wiring (`@provon/api`) calls only the named factories. Row-id prefixes (`user`, `apikey`, `emailtok`, `userauthcode`, `usergrant`) and plaintext-token prefixes (`uac_provon_`, `uat_provon_`, `urt_provon_`, `sk_provon_`) are distinct namespaces owned in this domain.

The UUIDv7 body format is preserved byte-for-byte from the historical stable algorithm: 48-bit big-endian Unix milliseconds, RFC version/variant markers, Web Crypto randomness, 32 lowercase hex digits. No derived (FNV) id or content fingerprint belongs to this domain; those stay with their other owning domains.

## Why Policy Stays Here

This code encodes **product policy**: token TTLs, resend cooldowns, redirect rules, hash iteration counts, and identity prefix namespaces. Those change on authentication timelines and therefore remain in this bounded context rather than in a generic utility package.

## Standards, Not Local Vocabulary

The OAuth flow implements RFC 6749 §4.1 (authorization code), RFC 7636 (PKCE), and RFC 8252 (native apps: loopback redirect, public client, no client secret). Names follow those RFCs — `AuthorizationCodeInput`, `AccessGrantMaterial`, `RefreshTokenRotation`, `OAuthGrantStore` — so the code reads the same way as the specs it implements.

Do not reintroduce invented synonyms for standard concepts. A reader who knows OAuth should be able to follow this package without a glossary, and a reader who does not should be able to look the terms up.

## Boundaries

- Has no workspace-package or runtime-dependency imports: it calls the Web Crypto API directly. It must not depend on `@provon/api`, `@provon/meta-store`, a persistence engine, an auth provider SDK, or any deployment target.
- Owns ports, not adapters. `@provon/meta-store` implements the stores; `@provon/api` mounts the routes and wires the providers.
- Owns no HTTP route mounting. `paths.ts` is a path _contract_ consumed by both sides, not a router.
