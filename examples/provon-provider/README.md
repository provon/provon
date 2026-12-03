# Managed provider example

Operator-only, **not** for customer deployments.

- `project.example.json` — the static project snapshot served as the managed
  `provon/*` models. Model patterns must be exact `provon/<alias>` names; each
  primary/fallback route must resolve to an enabled target with an enabled
  binding for that alias, and caps (`contextWindow`, `maxOutputTokens`) are
  validated at startup. Public caps are the conservative minimum across the
  chain.
- Credentials are never committed: bind them to the Gateway Worker, e.g.

  ```sh
  wrangler secret put PROVON_PROVIDER_PROJECT_JSON < project.json
  wrangler secret put PROVON_PROVIDER_CREDENTIALS_JSON < credentials.json
  ```

  `credentials.json` maps each target credential `secret` reference to its
  vendor credential, e.g.

  ```json
  {
    "official": { "apiKey": "sk-deepseek-…" },
    "cloudflare": { "apiKey": "cf-token-…" }
  }
  ```

The API Worker binds `PROVON_PROVIDER_PROJECT_JSON` (never the credentials) so
the Providers UI lists the managed model names; leave it unset on
self-hosted deployments and the `provon` provider stays invisible.
