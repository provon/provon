# app

Workbench UI source module for Provon.

- Owns: SvelteKit routes for the product UI, route-level universal data loading (`+page.ts`), feature view-models, reusable UI components, app-shell layout, browser-side API client code, and user-facing route state.
- Consumes the API routes from `@provon/api` and domain/telemetry types from their owning bounded-context packages and `@provon/telemetry-schema`.
- Is consumed by deployable entrypoints such as `services/node-server` and `services/cloudflare`; it is not itself a deployable application entrypoint or SvelteKit build root.
- Must not select a SvelteKit adapter or emit deployment artifacts. Each entrypoint owns its fixed Workbench Host configuration and build output.

## API Boundary

- `@provon/api` owns the Provon HTTP API, authentication/session handling, BFF route implementation, management services, and backend adapter wiring.
- Workbench code may call API endpoints through `src/lib/api/` and SvelteKit load functions, but must not become the source of truth for API behavior.
- Do not add protocol endpoints, AuthJS callbacks, API rewrites, database access, store implementations, migrations, or infrastructure clients here.
- If a feature needs new server behavior, add it to `@provon/api` first, then consume the routes from the app package.

## UI Guidance

- Keep route modules focused on URL state, SSR/client data loading, and composing feature components.
- Keep domain decisions and persistence rules out of Svelte components and view-models; those belong in `@provon/api`, the owning bounded-context package, `@provon/meta-store`, or `@provon/telemetry-store`.
- Preserve project-scoped Workbench data access through `/v1/projects/:projectId/...` unless the API routes change.
- Settings URLs are `/settings/account/{profile,security}`, `/settings/organizations/:slug/{general,members}`, `/settings/projects/:slug/{general,access,api-keys,notifications,models,rules,memories,mcp,danger}`, plus host-registered organization sections. The account menu exposes one Settings entry; project and organization switchers open the same overlay at their scope. Sign-out stays independent of whether account settings are enabled.
- Settings render in `SettingsOverlay`: a floating surface with a Notion-style grouped left navigation (Account, Workspace, Project) and a functional search filter. In-app opens use SvelteKit shallow routing (`pushState` + `replaceState`) so the current page stays mounted behind the overlay; direct links load the explicit `/settings/*` routes. Editable identity forms use `SettingsSaveAction`; capability guards remain authoritative. Account and organization settings must not inherit project Home breadcrumbs or project quickstart controls.
- Keep the settings architecture split by responsibility: `settings-route` owns the URL contract, `SettingsDataStore` owns per-scope cached data and invalidation, `settings-navigation` builds the navigation model from scope capabilities, and `SettingsOverlay` only composes shell, routing, dirty guard, and section components. Section switches within a cached scope must not re-enter a loading state.
- Settings content uses one layout standard: `SettingsSection` frames a section (720px content column, 24px rhythm, title/description/actions header) and `SettingsGroup` frames an in-section group. Overlay sections and full-page host extension settings both render through these frames; do not reintroduce card containers, per-section max widths, or ad-hoc heading scales.
- Host extensions append settings entries through `$workbench/navigation-extension`; the overlay merges them into the grouped navigation and defaults them to the Workspace group. Entries marked `fullPage` keep their own route and render through `SettingsPage` instead of the overlay. Hosts also register organization sections rendered inside the overlay through `$workbench/settings-extension`, addressed as `/settings/organizations/:slug/:section`.
- Prefer reusable component/view-model patterns for tables, drawers, filters, and detail pages instead of one-off UI logic.
- Desktop window chrome is optional and marker-driven: the desktop preload sets `html[data-platform]` and mirrors native fullscreen as `data-fullscreen`; browser deployments never set them. Workbench CSS reserves the traffic-light strip and declares drag regions through `[data-window-drag]` surfaces and the shared `[data-window-chrome-row]` band; `PageStack` supplies a top drag band for pages without a leading chrome row. Controls and body portals stay clickable. `$lib/desktop-window-drag.ts` pulses the recall mark when rows move because Electron recollects drag rects only after a computed app-region change. Mark new top-level chrome rows and scope desktop-only rules to `html[data-platform]`.
- The `desktop-shell` product module owns the Electron shell's own offline screens (`/startup`, `/browser-sign-in`, `/server`, `/agents`, `/update`) and their pure view-models and bridge contracts (`$lib/desktop-shell/bridge`). Only the `desktop` Workbench host (built by `desktop/workbench` with `adapter-static` for `provon-shell://app`) projects this module; never add it to `node` or `worker` hosts. Pages communicate with Electron exclusively through the injected `provonShell*` bridges, never HTTP APIs or Node APIs.

## Change Guidance

- Do not add backward compatibility shims for obsolete Workbench routes or API shapes.
- When existing server/protocol code is encountered in this package, treat it as a boundary violation to move toward `@provon/api` or a deployable app, not as a precedent for new code.
- Validate UI changes with both Host typechecks plus targeted `@provon/app` tests.
- Workbench Hosts and sibling UI sources share browser singleton dependencies through the Vite config's `resolve.dedupe` (`svelte-sonner`, `mode-watcher`). Keep toast producers, the shell Toaster, and theme state on one resolved instance; do not introduce separate stores to mask dependency-resolution drift.
