# Provon Desktop

The official macOS client opens a Provon Workbench — hosted Provon Cloud by default, or a server origin you configure. It requires a network connection to that server and uses the same account, organizations, projects, rules and traces as the web app. Closing the window keeps the app in the tray; quitting does not disable already installed hooks.

Email and password sign-in happens inside the desktop window. Third-party sign-in buttons (Google, GitHub, SSO) open the system default browser so the provider session already there is reused; the browser returns through a loopback authorization page and the resulting Workbench session is handed back to the app without an extra approval page. The waiting screen names the provider, can reopen the browser, copy the sign-in link, or cancel back to the sign-in page with the entered email and post-sign-in destination preserved. Provider failures and cancellations in the browser return to the app as a readable message, and completing sign-in brings the desktop window to the front. Connecting a provider from Account settings opens the Workbench security page in the browser and refreshes the desktop settings when you return. Other HTTPS links, including documentation and connector authorization, also open in the system browser.

Choose **Agents on This Computer…** from the top bar, the Workspace menu, the tray item, or the project setup guide to see and manage the coding agents installed on this computer. The top bar's **Agents** chip previews the icons of locally connected agents (up to two, with a `+N` count) and names them in its tooltip, updating as agents connect or disconnect. The window lists each supported agent — Claude Code, Codex, Cursor, OpenCode, Pi, and DeepSeek Harness — whether it is detected, and the project its installed hook or plugin config actually points at. DeepSeek Harness rows show a profile selector when several dsh profiles exist and reflect the selected profile's plugin state; connecting installs the Provon plugin into that profile and disconnect removes it and its Provon config. Select individual agents to connect them to the project currently open in Provon, or disconnect them. A successful connect or disconnect clears the selection. When the window cannot act — signed out, no project open, or the workspace could not be loaded — rows that cannot be acted on are disabled and the window names the next step instead of leaving buttons unexplained. Opening or switching projects updates an open Agents window immediately; connecting always targets the project shown in that window. Opening or switching projects never changes where agents report.

Connection changes are transactional: the app snapshots the affected hook configs and its CLI profile first, restores them if installation fails, and revokes only a newly created key, so a failed switch keeps the previous connection working. Device keys are reused per project (named with the computer's hostname) and revoked when no agent reports to that project anymore. Signing out in the Workbench confirms before disconnecting the agents this app connected on this computer, revoking their project keys and clearing the desktop CLI profile; hooks installed separately from a terminal are left untouched. The onboarding Connect step and project setup guide lead with the same agent manager through an injected `window.provonDesktop` bridge when running inside the desktop app.

The tray menu includes **Open Provon** and **Agents on This Computer…**. Closing the main window hides it to the menu bar and shows a one-time reminder that hooks stay active; use **Quit Provon** to stop the app. The shell follows the system light/dark appearance.

On macOS the main window and the Agents window are frameless: the native traffic lights sit over the page, the main process derives their position and the frame insets from one geometry module, and the preload injects those insets as CSS custom properties while marking the page with `data-platform`; the hosted Workbench reserves the injected top-left strip and marks its chrome rows as drag regions, and the shell-owned startup, sign-in, server and Agents pages carry their own drag strip. Fullscreen drops the reserved clearance.

The terminal launcher is `~/.provon/bin/provon` unless another CLI owns that location; its bin directory is added to the shell PATH idempotently when the app starts, so the Workbench's terminal instructions work before any agent is connected and a stale launcher from an older install is replaced. A desktop-owned launcher also lives at `~/Library/Application Support/Provon/cloud-cli/bin/provon`. Both use the bundled runtime, so Node is not required by app users. Only device settings, server settings, browser session storage, the launcher, the CLI profile and the desktop device-key state are kept locally. On startup the app removes the data, secrets, logs and local CLI profile left by the retired local-server build; it never opens or migrates that database.

## Server

By default the client connects to Provon Cloud: the Workbench at `https://app.provon.dev` and the API at `https://api.provon.dev`. Point it at a staging or self-hosted server through one of these sources, in precedence order:

1. **Command-line flags** — `--workbench-url <url>` and `--api-url <url>` (`--flag=value` is also accepted). Packaged app example: `open -a Provon --args --workbench-url https://provon.example.com`.
2. **Environment variables** — `PROVON_DESKTOP_WORKBENCH_URL` and `PROVON_DESKTOP_API_URL`. These apply to development and packaged builds.
3. **Saved settings** — choose **Workspace → Change Server…** in the app menu (also offered when the Workbench is unreachable). The values are stored owner-only in `remote.json` under the app data directory.
4. **Built-in defaults** — the Provon Cloud origins above.

A custom Workbench URL without an API URL at the same or a higher precedence level uses the Workbench origin for the API as well, which matches single-origin self-hosted deployments. Set the API URL separately when the API lives on another origin, as it does on Provon Cloud. URLs are normalized to their origin. HTTPS is required; HTTP is accepted only for `localhost`, `127.0.0.1`, and `[::1]`. Invalid flag or environment values stop startup with an error dialog; invalid saved values are ignored and fall back to the defaults.

Changing servers signs out and disconnects the agents this app connected on this computer, clears the desktop CLI profile, clears the browser session, and rewrites the bundled CLI launchers for the new API origin. Integrations installed separately from a terminal are left untouched.

## Development

From the `provon` repository root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @provon/desktop start
corepack pnpm --filter @provon/desktop test
corepack pnpm --filter @provon/desktop smoke
corepack pnpm --filter @provon/desktop dist:mac
```

`start` builds the CLI and starts Electron. `smoke` runs against disposable loopback fixtures with an isolated home; it needs a macOS graphical session, no cloud credentials. Development builds also accept `PROVON_DESKTOP_USER_DATA` and `PROVON_DESKTOP_CLI_PREFIX`; for staging, set both alongside the server URL variables so neither sessions nor launchers overlap with production.

`dist:mac` writes the app, DMG and ZIP under `desktop/release/` without publishing. Distribution signing and notarization require Apple credentials; without a Developer ID Application identity the build script ad-hoc signs the app for local testing and verifies the bundle signature. A local build is not a notarized release. There is no desktop backend deployment.
