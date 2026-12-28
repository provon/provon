<p align="center">
  <img src="./assets/provon-logo.svg" width="96" alt=""/>
</p>

<h1 align="center">Provon</h1>

<p align="center">
  <b>Turn your coding agent into a Super Agent.</b><br/>
  <sub>Give it the work. Get back to yours.</sub>
</p>

<p align="center">
  <a href="#quickstart"><b>Run your first task</b></a> ·
  <a href="https://demo.provon.dev">Open demo</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

---

Provon is an open-source workbench for the coding agent you already use. Give it a task and come
back to a result you can review or a blocker you can act on. The task keeps its history across
runs, so you can step away without losing your place.

## One task, from first run to review

You ask your agent to fix a bug and go back to your work. The agent commits the fix, but GitHub
rejects the push because its credentials expired. Here’s the kind of handoff you can see in
[Tasks](./docs/tasks/index.md#when-a-task-needs-you):

> **Needs you: GitHub rejected the push.**
>
> - **Last confirmed:** The fix is committed locally at `4b7c1e2`.
> - **To continue:** Restore push access, then select **Continue task**.

Provon passes the recorded commit to the next run and resumes the previous session when the
agent supports it. If the runner reported no checkpoint, the task says so.

Once the pull request is open, attach it to the same task. When your GitHub integration forwards
a review comment or a failed CI check, Provon can send the original request and the update back
to the agent in a follow-up run. You can review the new result or ask for changes on the same
task.

## Answer once, carry the decision forward

When an agent asks, “Which test command should I run?”, **Questions** can answer from project
memory or a previous answer from you or a teammate. If the evidence is missing or conflicts,
the agent still asks a person. This works for dispatched tasks and supported question prompts
in connected coding agents.

In **Tasks**, an automatic answer lets the agent pick up the same task. Choose **Why?** in the
task thread to see the evidence, or **Change answer** to correct it. Answers from people can
become [project memory](./docs/memory/index.md#who-writes-memory), so a later agent can reuse
the decision.

## Team-native from the first task

Start with a project of your own. You can come back tomorrow and see what the agent did, what
you decided, and what’s still open. When you work with teammates, share the task link. They can
pick up from the same progress and decisions without needing your chat.

Tasks, memory, and rules belong to the project. [Project memory](./docs/memory/injection.md)
gives supported agents the same decisions and conventions at session start, even when people use
different coding agents. [Guardrails](./docs/guardrails/index.md) enforce project rules at
connected boundaries.

[Checks](./docs/checks/index.md) review recorded runs for problems such as skipped verification,
retries that made no progress, and actions that broke an explicit restriction. When a problem
recurs, [Findings](./docs/findings/index.md) group it and point to the runs that show it.

## Quickstart

You can [explore the demo](https://demo.provon.dev) or run a task with your own agent:

1. **Connect one agent.** On macOS, open a project in [Provon Desktop](./desktop/README.md) and use
   **Agents on This Computer**. For a terminal setup, open a managed or
   [self-hosted Workbench](./docs/get-started/install.md), then follow the
   [CLI runner guide](./docs/cli/index.md#task-runner).
2. **Give it a task.** In **Tasks**, add a repository folder on the runner’s machine and choose
   your agent. Try: “Inspect this repository’s tests. Before recommending a change, ask me whether
   to prioritize faster feedback or more coverage. Leave the files untouched.”
3. **Follow the question.** In **Tasks**, choose **Answer and continue** if it is still open,
   or **Why?** if Provon answered it. The next run uses the answer and reports its recommendation
   in the same task.

Keep the runner online while work is executing. To get notified when a task needs you, enable
[task alerts](./docs/tasks/index.md#task-alerts) and leave the project open in Workbench.

## Learn more

- [Dispatch, resume, and review tasks](./docs/tasks/index.md)
- [Connect an agent or your own runtime](./docs/connect/index.md)
- [Test a project rule on a real call](./docs/get-started/quickstart.md)
- [Investigate a run](./docs/tracing/index.md)
- [Host Provon yourself](./docs/self-hosting/index.md)

The Super Agent idea draws on the
[DeepSeek Harness team’s research](https://github.com/deepseek-ai/dsh-superagent-prototype) on
agents that carry context across sessions, follow events, and involve people when it matters.

## Community

[Contribute](./CONTRIBUTING.md) ·
[GitHub Discussions](https://github.com/provon/provon/discussions) ·
[Discord](https://discord.gg/provon) ·
[Website](https://provon.dev) ·
[MIT license](./LICENSE)
