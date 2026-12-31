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

1. Connect an agent in [Provon Desktop](../../desktop/README.md) or follow the
   [CLI runner guide](../cli/index.md#task-runner).
2. Select **New task** in the sidebar, then choose the agent and runner. A project admin can add
   working folders on the runner’s machine; the primary folder is the agent’s working directory.
   Folders are optional: without one, the runner uses a persistent workspace for that task.
3. Describe the result you want and dispatch the task. The runner must stay online while the
   agent works. Open the task from the sidebar to see its progress or result.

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
- When the run finished, choose **Accept** or describe changes to send it back.
- Only inputs the previous run did not receive are repeated in the next run's prompt. When the
  previous agent session cannot be resumed, the next run receives the full task history instead.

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

## Inbox notifications

Use **Inbox notifications** in **Project Settings → Notifications** to choose whether alerts
cover tasks you dispatched or all tasks in the project, which kinds of handoffs and comment
activity alert you, and whether to use system notifications. Mentions and replies always reach
your Inbox, even on tasks you did not dispatch.

Provon saves these preferences per project member. Keep the project open in a background tab or
desktop window to receive alerts; system notifications also need permission from your browser or
desktop. Notification previews omit task contents.

## Review and follow up

Open a finished run in the task to review the result. Choose **Accept** when it meets the
request, or **Request changes** to send feedback for another run on the same task.

To share a screenshot, paste it into the **New task** prompt, the reply box, or the task thread
comment box, or choose the image button in the **New task** prompt or reply box. Attached images
stay in the task thread, and the runner downloads them for the agent on its next run.

Enabled [Checks](../checks/index.md) rules and project memories reach the task's agent through its
session-start context, the same way as interactive sessions, so the agent can decide which rules
fit its current task and check its own work before finishing. Check results are not collected back
into Provon.
