---
description: Dispatch work to an agent, pick up from a blocker, and review the result in the same task.
updated: 2026-12-31
---

# Tasks

Use **New task** in the sidebar to hand work to a connected agent, then open any task from
the sidebar task list to follow it from assignment through review. A task keeps the request,
runs, questions, and result together. You or a teammate with project access can open the same
task to see where the work stands.

## Start a task

1. Connect an agent to your organization in [Provon Desktop](../../desktop/README.md)
   (**Agents on This Computer** or **Organization Settings → Agents**), or follow the
   [CLI runner guide](../cli/index.md#task-runner). Connected agents belong to the organization
   and can run tasks in any project in it.
2. Select **New task** in the sidebar. The composer remembers the last agent you used and picks an
   online one when possible; choose another agent or computer from the agent picker. A project admin
   can add working folders for that computer; the primary folder is the agent’s working directory.
   Folders are optional: without one, the runner uses a persistent workspace for that task.
3. Describe the result you want and send the task. Enter sends and opens the task; Ctrl/⌘+Enter sends
   and keeps the composer open for another task. If the chosen computer is offline, the button reads
   **Queue task** and the task starts when the runner comes online. Draft text is kept per project.
   The sidebar lists tasks by what needs you first, with a visible status such as **Working**,
   **Needs answer**, **Failed**, or **In review**.

## Runners and projects

A **task runner** is one coding agent on one device in one organization; tasks remain project work
items. `provon runner start` registers one runner per connected agent at
`POST /v1/runners/register`, heartbeats and deregisters at
`.../:runnerId/heartbeat` and `.../:runnerId/deregister`, and claims queued runs from every project
in the organization at `.../:runnerId/runs/claim`. The server derives the organization from
the runner's organization-scoped API key with `tasks:run`.
Each runner asks the installed agent CLI which models it can run, falling back to its built-in
model list when the CLI cannot report them, and reports the list (and the CLI version) at
registration; while running it refreshes the list and re-registers when the models change.

Each claimed run carries its project ID. The same runner can execute runs for different projects
concurrently, subject to its capacity and each run's working folder. The runner works in each
project's source folders and
reports through the project’s run lifecycle routes under
`/v1/projects/:projectId/runners/:runnerId/runs/:runId/` (`start`, `messages`, `complete`, `fail`,
`question`, `cancel-ack`, `attachments`), passing project attribution to the agent through
`PROVON_TASK_TRACE_CONFIG` in each child process.
`GET /v1/projects/:projectId/runners` lists the organization’s runners available to that project.

Source folders (`/v1/projects/:projectId/source-folders`) stay per project and device so each
project maps to its own folders on the runner computer. A task uses the folders bound when it
first runs and keeps them for later runs, including when another agent takes over.

## Inbox

The **Inbox** in the sidebar shows one row per task that needs your attention. A row is either a
handoff that needs a person — answer a question, restore access, reconnect the runner, decide
how to continue, or review a finished result — or comment activity addressed to you: someone
@-mentions you, replies to your comment, or comments on a task you follow. When a task has both,
the newer one represents the row. The Inbox has three views: **Inbox**, **Snoozed**, and
**Archived**.

Open a task from the Inbox to see its handoff panel, when there is one, above the reply box. It
explains what is needed, which progress was last confirmed, and what you can do next. The
agent's reply and raw output stay in the conversation as evidence; open **Error details** in the
panel when you need the original error.

- If the agent asks a question, reply with **Answer and continue**.
- If something outside the task must be fixed first, fix it and then select **Continue task**.
- When the run finished, choose **Accept** or **Request changes** to send it back.
- When the previous session resumes, it receives the new team inputs. If a new session starts,
  Provon includes the task goal and recent context from the task thread.

The panel shows the last confirmed progress the runner reported: the new commit when there is one,
and the files the run changed (including uncommitted work and files in folders outside Git). If
neither was reported, the panel says so. Tasks that use the same folder on one computer run one at
a time. A task waiting for an offline runner appears in the Inbox with the computer to bring back
online.

Provon carries confirmed progress into the next run when the runtime reported one. It resumes the
saved session if the agent supports it. If the runner went offline during an external write, verify
whether the write took effect before repeating it. Canceling settles immediately when the runner is
offline; otherwise the runner is asked to stop the agent and the task closes when acknowledged or
after a short timeout.

In the task thread, mention a teammate with `@` in a comment; `@all` notifies every project
member. Use **Reply** on a comment to reply to its author. Mentions always notify the people
named, and a task's creator, commenters, and mentioned members get later comments on the task.
Your own actions never notify you.

Opening a task from the Inbox marks its item read. You can snooze an item for a while, or archive
it without acting on the task. A new handoff or comment activity on the same task comes back to
**Inbox** unread, even if the previous item was snoozed or archived. A new handoff or direct
mention wakes a snoozed task; routine replies and comments wait until the snooze ends.

## Review and follow up

A task keeps every run in one continuous timeline, separated by **Run 1**, **Run 2**, and so on.
Send a follow-up at any point from the composer:

- While a run is queued or working, follow-ups are queued above the composer and the oldest one
  starts automatically when the current run finishes. You can edit or remove a queued follow-up.
  When no run is active (for example after a failed run), **Run now** starts it immediately.
- If the agent asks a question, answer it in the **Agent question** card to continue.
- When a run finishes, review the result inline and choose **Accept** or **Request changes**.
- An accepted or canceled task can be started again with **Continue task**.
- **Stop** in the header stops the current run; **Cancel task** in the task menu closes it.

To switch agents, open the agent and model menu in the reply box and choose another agent on
the same computer. Send your reply to use that agent for the next run. A queued reply keeps
the agent you selected when you sent it.

The timeline marks the switch with **Context handoff**. The incoming agent gets the task
goal, recent replies and team decisions that fit in the handoff, and the last confirmed
progress. When you switch back to an agent with a resumable session, it receives the context
it missed while the other agent was working.

The task page updates over a live connection instead of polling: status, messages, queued
follow-ups, and comments appear as they change until the task is accepted or canceled.

To share a screenshot, paste it into the **New task** prompt, the reply box, or the task thread
comment box, or choose the image button in the **New task** prompt or reply box. Attached images
stay in the task thread, and the runner downloads them for the agent on its next run.

Enabled organization [Guides](../guides/index.md) and memories visible to the project reach the
task's agent through its session-start context, the same way as interactive sessions, so the agent
can decide which guides and rules fit its current task and check its own work before finishing.
Provon does not collect results back.
