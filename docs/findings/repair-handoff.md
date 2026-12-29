---
description: Turn a reviewed Finding into a GitHub, GitLab, Linear, or Jira work item — connectors, issue body, handoff lifecycle, resolution sync rules, error codes, and verification.
updated: 2026-12-19
---

# Repair handoff

Repair handoff turns a reviewed Finding into a tracked work item. Provon creates a scoped issue and
syncs external resolution back; it never edits the repo or applies a patch.

```mermaid
sequenceDiagram
  participant U as Reviewer
  participant P as Provon
  participant T as Tracker
  U->>P: Confirm & create
  P->>T: Issue (goal, cause, evidence, metadata)
  T-->>P: External id + URL
  P-->>U: Confirmed + workItem
  Note over T: Fix ships; PR merged / issue done
  P->>T: Sync
  T-->>P: Done + check conclusions
  P-->>U: awaiting_verification → resolved / regressed
```

## Providers

| Provider | Default destination    | Resolution sync                                                                                                                                                     |
| -------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub   | `owner`, `repo`        | Merged PR whose linked checks finish `success`/`neutral`/`skipped` → `resolved`; closed issue, failing/pending/absent checks, or no runs → `awaiting_verification`. |
| GitLab   | project path           | Create/update issue; completion → `awaiting_verification`.                                                                                                          |
| Linear   | `team`                 | Create/update issue; completion → `awaiting_verification`.                                                                                                          |
| Jira     | `project`, `issueType` | Create/update issue; completion → `awaiting_verification`.                                                                                                          |

Configure the tracker from the issue tracker menu on **Findings** before creating an item. One
primary work item per Finding at a time.

## Repair loop

<Steps>
  <Step title="Reproduce">
    Run one real task with a complete goal; confirm in the trace view (Finding evidence →
    **View in trace**) prompt, model, tool, result, and final answer.
  </Step>
  <Step title="Check">
    Enable a check rule for future runs or scan a window for history; completed runs need not
    produce Findings.
  </Step>
  <Step title="Review">
    Confirm mechanism (not symptom), citations, severity/confidence, and a narrow repair direction;
    dismiss unsupported Findings.
  </Step>
  <Step title="Hand off">
    Create the issue; Provon fills goal, cause, evidence, remediation, correlation metadata — no
    checkout or patch.
  </Step>
  <Step title="Verify">
    After shipping, inspect new traces; a later occurrence reopens as regression, and absence of
    evidence is not proof.
  </Step>
</Steps>

For the check that surfaces this issue, see the
[count-contradiction example](../checks/index.md#worked-example-count-contradiction).

## Connectors

**GitHub OAuth** — set `GITHUB_INTEGRATION_CLIENT_ID` / `..._SECRET` and register callback
`https://<api-origin>/v1/integrations/github/callback`. In **Findings → tracker menu → GitHub →
Connect GitHub**, authorize, then set default owner/repo. Default scope `repo` (issues + PR reads in
private repos).

**GitHub token** (local/no OAuth) — enter a token that creates issues and reads PRs (`ghp_...`
classic or `github_pat_...` fine-grained), then owner/repo; prefer narrowest repo access.

**GitLab / Linear / Jira** — deployment OAuth credentials + project authorization; callback
`https://<api-origin>/v1/integrations/<connector>/callback` (exact URL in the setup dialog).

| Connector | Required variables                    | Scope override              |
| --------- | ------------------------------------- | --------------------------- |
| GitLab    | `GITLAB_INTEGRATION_CLIENT_ID/SECRET` | `GITLAB_INTEGRATION_SCOPES` |
| Linear    | `LINEAR_INTEGRATION_CLIENT_ID/SECRET` | `LINEAR_INTEGRATION_SCOPES` |
| Jira      | `JIRA_INTEGRATION_CLIENT_ID/SECRET`   | `JIRA_INTEGRATION_SCOPES`   |

Set the default destination on the connector card to omit `destination` on creation.

## Create a work item

Workbench: expand a Finding → **Confirm & create** (unreviewed) or **Create work item**
(confirmed). The reference is stored as `github:owner/repo#number`.

```http
POST /v1/projects/:projectId/checks/findings/:findingId/handoffs
```

```json
{ "provider": "github", "destination": { "owner": "provon", "repo": "provon" } }
```

Omit `destination` for the connector default. Success returns the enriched Finding with `handoff`
and `workItem`, and confirms once the provider returns an external identity.

### Handoff error responses

| Code                           | Status | Meaning                                               | Remedy                            |
| ------------------------------ | ------ | ----------------------------------------------------- | --------------------------------- |
| `HANDOFF_PROVIDER_UNAVAILABLE` | `503`  | Misconfigured/unreachable provider or rejected token. | Fix connector/credentials, retry. |
| `HANDOFF_ALREADY_EXISTS`       | `409`  | Current handoff/primary item exists.                  | Sync/Replace or resolve existing. |
| `HANDOFF_NOT_RETRYABLE`        | `409`  | Failed handoff cannot retry as-is.                    | Replace or Abandon.               |
| `ACTIVE_WORK_ITEM`             | `409`  | Dismissal blocked while `todo`/`doing`/`unknown`.     | Finish + sync first.              |
| `WORK_ITEM_NOT_DONE`           | `409`  | Manual resolution blocked until item done.            | Sync, then verify.                |

## Issue body

```text
Goal · What is wrong · Cause assessment · Evidence · Verification
Provon correlation metadata (Finding ID + analysis revision)
```

The hidden metadata lets retries recover a remotely created issue after a local commit failure. Keep
credentials and private payloads out of bodies.

## Lifecycles and actions

```text
FindingHandoff: pending → completed
                 pending → failed → pending (Retry) → Abandon
FindingWorkItem: todo → doing → done
                  todo/doing → canceled
Sync status:     synced <-> error
```

- **Sync** returns `updated`, `unchanged`, `failed`, `not_syncable`, or `not_current`.
- **Retry** re-runs a failed handoff; **Replace** starts a new handoff replacing the primary after
  creation; **Abandon** stops tracking a failed handoff with no external item.
- Active items block dismissal and manual resolution; mark done, sync, verify.

## Resolution sync

- **GitHub**: merged PR → `resolved` only when linked checks all finish `success`/`neutral`/`skipped`
  and none fail, time out, cancel, or need action. Closed issue; merged PR with failing/pending/no
  checks; or open PR → `awaiting_verification`. Merge/close alone is not improvement proof.
- **GitLab/Linear/Jira**: done state → `awaiting_verification`; a user must verify in Provon.

A new occurrence after `resolvedAt` → `regressed`; reopening a done item during sync rolls
resolution backward.

## Secrets and limits

Project API keys authenticate OTLP/API clients, not connectors. Connector credentials are per
project and encrypted with the deployment integration secret; disabling pauses use, deleting removes
record and secret. Never put keys/tokens in connector fields or issue bodies.

Limits: one primary item per Finding (secondary refs are history); only GitHub auto-verifies via
checks; sync never edits/forces/closes the tracker or patches; pre-handoff historical occurrences
cannot retroactively verify repair.

Other integrations: [OpenTelemetry](../tracing/opentelemetry.md) for evidence;
[Connectors CLI](../cli/connectors.md) for scripted management.
