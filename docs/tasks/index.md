---
description: Dispatch work to a coding agent, pick up from a blocker, and review the result in the same task.
updated: 2026-12-28
---

# Tasks

Use **Tasks** to hand work to a connected coding agent and follow it from assignment through
review. A task keeps the request, runs, questions, and result together. You or a teammate with
project access can open the same task to see where the work stands.

## Start a task

1. Connect an agent in [Provon Desktop](../../desktop/README.md) or follow the
   [CLI runner guide](../cli/index.md#task-runner).
2. In **Tasks**, select the agent and runner. A project admin can add the source folders on the
   runner’s machine. The primary folder is the agent’s working directory.
3. Describe the result you want and dispatch the task. The runner must stay online while the
   agent works. Reopen the task to see its progress or result.

## When a task needs you

Open the task to see what stopped the work, the last checkpoint the runner reported, and what
you can do next. The agent might need an answer, lose contact with its runner, or hit a blocker
such as a Git push rejected for authentication.

- If the agent asks a question, reply with **Answer and continue**.
- If a blocker needs to be fixed first, fix it and then select **Continue task**.

Provon includes the last observed local commit in the next run when it has one. It resumes the
saved session if the agent supports it. If the runner did not report a checkpoint, the task says
so. If the runner went offline during an external write, verify whether the write took effect
before repeating it.

## Task alerts

In **Tasks**, select **Notify me when tasks get blocked** to receive system notifications for
tasks you dispatched. Keep the project open in a background tab or desktop window. Notification
previews omit task contents. If you close Provon, reopen **Tasks** to see outstanding blockers.

## Review and follow up

Open a finished run in the task to review the result. Choose **Accept** when it meets the
request, or **Request changes** to send feedback for another run on the same task.

Use **Watch pull request** to link an open GitHub pull request. When your GitHub integration
forwards an eligible review comment or failed CI check, Provon can start a follow-up run with
the original task and the update.

To investigate a problem that keeps recurring across runs, use [Checks](../checks/index.md)
and review the evidence in [Findings](../findings/index.md).
