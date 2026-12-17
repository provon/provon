# Workbench onboarding

The first time you open the Provon Workbench you see a four-step onboarding flow:
**Workspace → Connect → Rule → Discover**. The goal is to connect one agent path, enable one
simple rule, and see a block become a trace signal. This page explains each step and how it maps
to the [Quickstart](./quickstart.md).

## Before you start

Make sure you can reach a Provon deployment:

- **Managed**: open your Provon Workbench and sign in. For the public demo, use the **Open demo**
  link on provon.dev.
- **Self-hosted**: run the installer, start the server, and open the Workbench URL printed in the
  logs. See [Install Provon](./install.md).

## Step 1: Workspace

Create an organization and a project.

- An **organization** holds your team members and their roles, and the organization name and slug.
- A **project** holds traces, Findings, and Rules.

The Workbench suggests placeholder names. You can rename them later in **Organization settings** and
**Project settings**.

After you confirm the names, Provon creates the project and generates a project API key. Copy it
immediately — it is shown only once.

## Step 2: Connect

Pick one integration. The three options speak the same Guard decision contract
(`POST /v1/eval`, with the project derived from the API key):

1. **Agent hooks** (recommended for coding agents) — run `provon setup guard` and
   `provon setup ingest`, or the interactive `provon setup`, to install PreToolUse guard hooks plus
   PostToolUse/Stop trace hooks for Claude Code, Codex, Cursor, OpenCode, dsh, and Pi. Each tool
   call is evaluated before it runs.
2. **HTTP API & SDK** — call the Guard decision API with cURL or the TypeScript/Python/Go SDK and
   enforce the returned `allow` / `deny` decision in your own runtime. The snippet calls the Guard
   decision endpoint directly.
3. **DSH plugin** — install the native `@provon/dsh` cordis bundle for in-process guard decisions
   and one trace per DeepSeek Harness turn.

If you use a coding agent, the **Copy prompt** action under the guides gives it a project-specific
brief; the agent inspects the repository and installs the hooks using your conventions.

You can also connect later from the **Connect** popover in the top bar, **API keys**, or
**Settings → Models**. See [Choose an integration](../connect/index.md) for a detailed comparison.

## Step 3: Rule

Add the simplest rule: block one custom policy term with the deterministic **Custom policy terms**
rule. It needs no model or provider key.

1. Keep the suggested term or type your own (comma-separated for several terms).
2. Select **Create & enable rule**. The rule is saved in **Enforce** mode.
3. The panel immediately runs a sample `send_email` tool call containing the term and shows
   **blocked**. Use **Test a call** to repeat the check.

The full rule catalog, per-rule actions (Log / Block / Redact), and model-backed checks live on the
**Rules** page under **Guardrails** (`/rules?family=guardrails`); **All rules** links there.

## Step 4: Discover

The final step links directly to the two surfaces the rule feeds:

- **Traces** — agent-hook and DSH runs record every evaluation, including blocks, as trace spans by
  default, with the rule that fired. A direct HTTP API/SDK integration receives the decision and
  can ingest the matching span itself.
- **Findings** — diagnosis clusters repeated, same-kind issues into one Finding with an occurrence
  count.

Use **Analyze a past conversation → Find Findings** to run the enabled diagnostic Rules against the
most recent conversation and surface Findings. Discover confirms that traces reach the right
project, conversation identity is stable, and the trajectory can be reconstructed.

If no Finding appears, that can be correct. Healthy conversations and weak candidates are
intentionally excluded. See [No Findings appear from automatic diagnosis](./troubleshooting.md#no-findings-appear-from-automatic-diagnosis).

## Success Check

- The organization and project exist and the project API key was copied before leaving the page.
- The first rule is active and the inline sample returns **blocked**.
- At least one trace appears in **Traces** with a stable conversation identifier after an agent run.
- **Find Findings** either lists candidates or returns an empty result on a healthy conversation;
  an empty result is not a failure by itself.

## Troubleshooting

| Symptom                             | Likely cause                                                   | Fix                                                                                                                                      |
| ----------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Inline test says **allowed**        | The term differs from the sample or the rule action is **Log** | Use an exact term; the onboarding save enables the rule with a block action; check the status badge and action on **Rules → Guardrails** |
| No trace after the **Connect** step | Exporter not flushed, or wrong project key                     | Re-run one request; verify key matches the project; see [Troubleshooting](./troubleshooting.md#otlp-succeeds-but-no-trace-appears)       |
| **Find Findings** returns empty     | Healthy conversation or thresholds filtering candidates        | Expected on healthy sessions; check enabled Rules and thresholds on **Rules → Diagnostics** (`/rules?family=diagnostics`)                |
| Connector menu missing a tracker    | Connector not configured for the project                       | Enable the tracker with token or OAuth; see [Troubleshooting](./troubleshooting.md#create-repair-issue-fails)                            |
| Local CLI cannot reach the app      | `PROVON_API_URL` misconfigured                                 | Use `https://<your-provon-api-origin>` for managed (no `/v1` suffix); see [Install](./install.md)                                        |

## After onboarding

Once onboarding is complete:

- Open **Traces** to inspect the full trajectory and guard matches.
- Open **Rules → Guardrails** to add model-backed checks or set individual rule actions to Log for shadow review.
- Open **Rules → Diagnostics** (`/rules?family=diagnostics`, or **Configure rules** on Findings) and enable at least one diagnostic Rule so future conversations are analyzed automatically.
- Open **Findings** to confirm, dismiss, or hand off supported problems.
- On **Findings**, open the issue tracker menu to link GitHub, GitLab, Linear, or Jira for repair handoff.

Follow the [Quickstart](./quickstart.md) for the complete trace-to-Finding workflow, or continue
with the [repair loop](../findings/repair-handoff.md).
