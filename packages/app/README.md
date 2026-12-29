# @provon/app

Workbench UI source module for Provon. This package owns components, page
modules, server hooks, Host manifests, and deterministic route projection.
It is not a SvelteKit application root and does not select a deployment adapter.

Each deployable entrypoint owns a fixed SvelteKit Host:

| Host                             | Host name | Adapter                                |
| -------------------------------- | --------- | -------------------------------------- |
| `services/node-server/workbench` | `node`    | `@sveltejs/adapter-node`               |
| `services/cloudflare/workbench`  | `worker`  | `@sveltejs/adapter-static` (Pages SPA) |

`workbench-build/prepare-host.ts` materializes a Host's selected routes and runs `svelte-kit sync` before `svelte-check`. `dev`, `build`, and explicit regeneration are handled directly by Vite through a `workbenchMaterializePlugin` that runs inside each Host's `vite.config.ts`. Generated routes, `.svelte-kit`, Vite caches, and artifacts live under the owning Host, so targets can build concurrently without sharing mutable tool state.

## Layout

| Path               | Owns                                                                 |
| ------------------ | -------------------------------------------------------------------- |
| `src/workbench/`   | Product modules and the Host manifest that compose Workbench         |
| `workbench-build/` | Route materialization, Host projection, and Host config factories    |
| `src/lib/`         | Reusable view-models, UI components, and the browser-side API client |

`Workbench` and `workspace` are distinct terms and must not be used
interchangeably:

- **Workbench** is the product UI itself. `src/workbench/` holds
  the product modules it is assembled from, and `$workbench/*` aliases resolve
  the per-Host slots and capability manifest.
- **workspace** is a domain noun owned by the API: the whole of one user's
  organizations and projects, served by `/v1/workspace*`. Workspace-scoped UI
  lives in `src/lib/workspace/` (state and route helpers) and
  `src/workbench/product-modules/workbench-shell/components/workspace/` (switchers and dialogs);
  the `workbench-shell` module composes them into the sidebar chrome.

## Dev

```bash
# Starts a normal Vite Workbench server on :3000 and the API on :3001.
pnpm dev
```

## Architecture

- Authenticated project and settings routes are client-rendered. Public auth
  routes and form actions can execute in the concrete SvelteKit Host.
- Workbench API calls use the normalized project-scoped prefix
  `/v1/projects/:projectId/...` (cookie-session authenticated).
- The app package exposes runtime hooks for deployable entrypoints; runtime
  wiring remains in `services/node-server` and `services/cloudflare`.
- The Cloudflare Workbench resolves browser API requests directly to
  `api.provon.dev`; the API Worker allows only the configured Workbench Origin
  and credentialed session requests.

## Routes

- `/projects/:projectId` is the project home; `/projects/:projectId/tasks/:taskId`
  shows one task, its runs, and the run trace panel.
- `/projects/:projectId/dashboard` and `/projects/:projectId/dashboard/:dashboardId`
  show dashboards and their query widgets.
- `/projects/:projectId/findings` and `/projects/:projectId/findings/:findingId`
  review findings and their evidence.
- `/projects/:projectId/playground`, `/playground/decisions`, `/providers/:provider`,
  and `/routing` cover comparison runs and model routing.
- `/settings/*`, `/onboarding`, and `/auth/*` cover Workbench setup,
  account/project/organization settings, and authentication.
- Observed conversations, traces, and users have no standalone routes; they open in
  the Sessions drawer from tasks, dashboards, findings, rules, and memories.

## Data Flow

- Feature pages derive the active project from the URL instead of falling back
  to a client-side default project.
- Trace observations are served through the API routes.
- Components may still refresh data client-side after the initial load, but the
  route load owns the first render and deep-linkable URL state.
