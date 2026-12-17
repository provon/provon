# Repair Handoff

Repair handoff turns a reviewed Finding into a tracked work item in an issue tracker. Provon does
not edit the repository or apply patches; it creates a scoped issue and synchronizes the external
resolution status back to the Finding.

Supported issue trackers:

| Provider | Default destination fields | Resolution sync behavior                                                                                                                                                                                                                    |
| -------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub   | `owner`, `repo`            | Merged PR whose linked check runs finish with `success`, `neutral`, or `skipped` conclusions projects to `resolved`; a closed issue, a merged PR with failing/pending/absent checks, or no check runs at all enters `awaiting_verification` |
| GitLab   | project path               | Creates/updates issue; completion enters `awaiting_verification`                                                                                                                                                                            |
| Linear   | `team`                     | Creates/updates issue; completion enters `awaiting_verification`                                                                                                                                                                            |
| Jira     | `project`, `issueType`     | Creates/updates issue; completion enters `awaiting_verification`                                                                                                                                                                            |

Configure the issue tracker from the issue tracker menu on the **Findings** page before creating a work item.
Only one primary work item can exist for a Finding at a time.

## The repair loop

Handoff is the middle of a closed loop, not the end of the work:

1. **Reproduce a representative failure** — run a real agent task with one complete user goal, then
   open **Traces** and confirm the trajectory carries the prompt, model, tool, result, and final
   answer evidence.
2. **Run diagnostics** — enable at least one diagnostic Rule on the Rules page **Diagnostics** tab
   (`/rules?family=diagnostics`) so future conversations are analyzed automatically; to process existing
   evidence, run a Rule against a selected window. A completed run does not always produce a Finding:
   healthy conversations and candidates below the signal or confidence thresholds are intentionally
   excluded.
3. **Review the Finding** — confirm it names the failure mechanism (not just a symptom), cites trace
   or span evidence, carries an appropriate severity and confidence, and gives a repair direction
   narrow enough to implement and verify. Confirm actionable Findings and dismiss unsupported ones;
   see [Findings](./index.md) for the full lifecycle.
4. **Hand off the repair** — create the work item described below. Provon fills in the goal, cause
   assessment, evidence, remediation direction, and correlation metadata; it never checks out the
   repository or applies a patch.
5. **Verify the outcome** — after the change ships, inspect new traces for the same behavior. A
   later occurrence can reopen a resolved Finding as a regression; the absence of new evidence is
   not proof the repair worked.

For local or CI-oriented diagnosis without persisting Findings, use
[CLI diagnosis](../cli/diagnose.md). For a trace-to-Finding walkthrough with a concrete contradiction
fixture, see the [count contradiction example](./index.md#worked-example-a-count-contradiction).

## Configure GitHub

GitHub is the only provider that can automatically verify a merged pull request as the resolution.

### With OAuth

The deployment must provide:

```bash
GITHUB_INTEGRATION_CLIENT_ID=...
GITHUB_INTEGRATION_CLIENT_SECRET=...
```

Register this managed callback:

```text
https://<your-provon-api-origin>/v1/integrations/github/callback
```

Then:

1. On the **Findings** page, open the issue tracker menu and choose **GitHub**.
2. Select **Connect GitHub** and authorize repository access.
3. In the same dialog, set **Default owner** and **Default repo** and save.

The default OAuth scope is `repo` because Provon must create and read Issues and inspect associated
pull requests, including in private repositories.

### With A Token

For local development or a deployment without OAuth:

1. On the **Findings** page, open the issue tracker menu and choose **GitHub**.
2. Enter a token that can create Issues and read pull requests in the target repository.
3. Set **Default owner** and **Default repo**, then save.

Tokens may use the classic `ghp_...` or fine-grained `github_pat_...` form. Prefer the narrowest
repository access that still supports Issues and pull-request reads.

## Configure GitLab, Linear, And Jira

Each connector uses deployment-level OAuth credentials and project-level authorization. Register the
callback at:

```text
https://<your-provon-api-origin>/v1/integrations/<connector>/callback
```

The exact redirect URL for your deployment is shown in the connector setup dialog in the Workbench.

Required environment variables:

| Connector | Required variables                                                 | Optional scope override     |
| --------- | ------------------------------------------------------------------ | --------------------------- |
| GitLab    | `GITLAB_INTEGRATION_CLIENT_ID`, `GITLAB_INTEGRATION_CLIENT_SECRET` | `GITLAB_INTEGRATION_SCOPES` |
| Linear    | `LINEAR_INTEGRATION_CLIENT_ID`, `LINEAR_INTEGRATION_CLIENT_SECRET` | `LINEAR_INTEGRATION_SCOPES` |
| Jira      | `JIRA_INTEGRATION_CLIENT_ID`, `JIRA_INTEGRATION_CLIENT_SECRET`     | `JIRA_INTEGRATION_SCOPES`   |

Set the default destination in the connector card so that work-item creation can omit explicit
`destination` fields.

## Create A Work Item

From the Workbench:

1. Expand a Finding.
2. Select **Confirm & create** if the Finding is unreviewed, or **Create work item** if it is
   already confirmed.
3. Provon creates the issue in the default repository and stores `github:owner/repo#number` on the
   Finding.

From the API:

```http
POST /v1/projects/:projectId/diagnostics/findings/:findingId/handoffs
```

```json
{
  "provider": "github",
  "destination": {
    "owner": "provon",
    "repo": "provon"
  }
}
```

Omit `destination` to use the connector default. A successful start returns the enriched Finding view (with
the new `handoff` and `workItem`) and confirms the Finding once the provider returns an external identity.

### Handoff error responses

| Code                           | Status | Meaning                                                                        | Remedy                                                        |
| ------------------------------ | ------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `HANDOFF_PROVIDER_UNAVAILABLE` | `503`  | Connector misconfigured, unreachable, or token rejected                        | Check the connector settings and credentials, then retry      |
| `HANDOFF_ALREADY_EXISTS`       | `409`  | A current handoff or primary work item already exists                          | Use **Sync**, **Replace**, or resolve the existing item first |
| `HANDOFF_NOT_RETRYABLE`        | `409`  | The failed handoff cannot be retried as-is                                     | **Replace** to start a new handoff, or **Abandon** it         |
| `ACTIVE_WORK_ITEM`             | `409`  | Dismissal blocked while the work item is active (`todo` / `doing` / `unknown`) | Finish and sync the work item first                           |
| `WORK_ITEM_NOT_DONE`           | `409`  | Manual resolution blocked until the work item is done                          | Sync the external item, then verify the Finding               |

## Issue Body

Each created issue contains:

```text
Goal
What is wrong
Cause assessment
Evidence
Verification
Provon correlation metadata
```

The hidden correlation metadata block includes the Finding ID and analysis revision so retries can
recover a remotely created issue after a local commit failure. Keep credentials and private payloads
out of issue bodies.

## Handoff and Work Item Lifecycles

Creation is tracked separately from the external resource:

```text
FindingHandoff: pending -> completed
                        \-> failed -> pending (retry)
```

A `FindingWorkItem` is created only after the provider returns an external ID, key, and URL:

```text
todo -> doing -> done
  \--------------> canceled
```

Work item sync status is independent:

```text
synced <-> error
```

Actions available from the Workbench and API:

- **Sync**: manually pull the latest external status. Returns `updated`, `unchanged`, `failed`,
  `not_syncable`, or `not_current`.
- **Retry**: re-run the current failed handoff.
- **Replace**: start a new handoff that replaces the primary work item after successful creation.
- **Abandon**: stop tracking a failed handoff; no external work item exists yet.

A Finding with an active work item (`todo`, `doing`, or `unknown`) cannot be dismissed or manually
resolved. Mark the external work item done, sync, and then verify the Finding.

## Resolution Sync

- **GitHub**: during sync, a merged pull request resolves the Finding (`resolved`) when its linked check runs
  all finish with conclusions `success`, `neutral`, or `skipped`, and none fail, time out, are cancelled, or are
  action required. A closed issue; a merged PR with failing or pending checks; a merged PR with no check runs;
  or a PR still open projects to `awaiting_verification` — closing or merging the external item alone is not
  proof of task-level improvement.
- **GitLab, Linear, Jira**: the external issue reaching a done state moves the Finding to `awaiting_verification`.
  A user must then mark the Finding verified in Provon.

A later occurrence after `resolvedAt` flips the Finding back to `regressed`; reopening a done work item during
sync also rolls resolution backward rather than silently staying closed.

## Access And Secrets

- Project API keys authenticate OTLP and API clients; they are not connector credentials.
- Provider credentials and connector secrets are stored per project.
- Connector secrets are encrypted with the deployment integration secret.
- Disabling a connector pauses its use without deleting the stored configuration.
- Deleting a connector removes the project record and its stored secret.

Do not place provider keys, project API keys, or connector tokens in connector configuration fields or issue
bodies.

## Limitations

- One primary work item per Finding; secondary references are tracked as history, not as parallel handoffs.
- Only GitHub carries automatic check-based verification; other providers always require explicit verification.
- Sync pulls external status; it never edits the tracker, forces a close, or applies a patch.
- Historical occurrences from before the handoff cannot retroactively verify a repair.

## Other Integrations

This page covers issue-tracker repair handoff only. For trace evidence integrations such as OTLP
or Agent transcripts, see [OpenTelemetry setup](../tracing/opentelemetry.md). For scripted connector
management, see [Connectors CLI](../cli/connectors.md).
