---
description: Resolve Findings handoff failures, tracker sync issues, and unexpected regressions.
updated: 2026-12-19
---

# Findings troubleshooting

Use this guide when an existing Finding cannot be handed off, synced, or resolved. For an
empty queue, a skipped or failed run, or too many false positives, see
[Checks troubleshooting](../checks/troubleshooting.md).

## Handoff and work item errors

| Code / symptom                       | Fix                                                                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `HANDOFF_PROVIDER_UNAVAILABLE` (503) | Provider enabled/reachable? Default destination set? Token expired/revoked? Retry after recovery.                                    |
| `HANDOFF_ALREADY_EXISTS` (409)       | One current handoff: retry/abandon failed one or **Replace** for an existing primary item.                                           |
| `HANDOFF_NOT_RETRYABLE` (409)        | **Retry** only on `failed` `FindingHandoff`; with a `FindingWorkItem` use **Sync**, else **Replace**.                                |
| `ACTIVE_WORK_ITEM` (409)             | Finish the `todo`/`doing`/`unknown` item, sync, then change review state.                                                            |
| `WORK_ITEM_NOT_DONE` (409)           | Sync to done first; see [resolution sync](./repair-handoff.md#resolution-sync) for GitHub auto-resolution.                           |
| Sync `failed`/`error`                | Expired/revoked OAuth, deleted issue, changed default destination, provider down/rate-limited → reconnect, **Sync**, or **Replace**. |

Sync vocabulary has two layers — attempt outcome is not the stored field:

| Layer               | Values                                                          | Behavior                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stored `syncStatus` | `synced`, `error`                                               | Latest snapshot result; `error` carries the failure message.                                                                                                        |
| Attempt outcome     | `updated`, `unchanged`, `failed`, `not_syncable`, `not_current` | `updated` refreshed; `unchanged` matched; `failed` adapter/deleted/fetch threw (sets `error`); `not_syncable` no external identity; `not_current` replaced primary. |

## Regression

`regressed` requires a **new occurrence after `resolvedAt`**; backfills cannot cause it. Verify the
trace postdates the deploy, conversation id matches, the mechanism is the same (not a new issue),
and a reopened/failing external item was synced.
