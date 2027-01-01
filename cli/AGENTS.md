# AGENTS.md

## Package Positioning

`cli` is the command-line entry point for Provon workflows around the Workspace API and shared core primitives. It does not own the repository development server entrypoint; repository development is started with `pnpm dev`, which boots `services/node-server`.

Its responsibility is to provide command-line automation that matches Workbench semantics without becoming a separate product line or an alternate application server launcher.

## Design Principles

- The CLI is the command-line form of the Workbench, not a separate product line. Its feature semantics should stay aligned with the Workbench wherever possible.
- The CLI owns argument parsing, runtime orchestration, user-facing output, process lifecycle management, and the transcript format adaptation used only by CLI workflows. `src/transcripts` keeps parsing and OTel projection runtime-agnostic and separate from filesystem access and upload orchestration.
- The user-facing install surface is two products: `provon hook install|uninstall|status` for coding-agent hooks and `provon plugin install|uninstall|status dsh` for the in-process DeepSeek Harness plugin. One `hook install` writes both the synchronous decision events and the evidence events; every installed command invokes the single hidden runtime entry `provon hook invoke <source> <event>`, which routes pre-tool events to the guard and the rest to trace upload. There is no standalone trace/guard command surface or transcript backfill command; `provon guides` prints organization guides as agent context or a skill document, and the CLI does not host a local transcript viewer or expose a dedicated `transcripts` command.
- Core business logic should live in the appropriate domain package or deployable entrypoint. Avoid duplicating business logic inside the CLI.
- `provon runner` manages the process that claims project tasks and launches local coding agents. The runner can register multiple project and agent pairs; it lives under `src/task-runner/`.
- Command implementations should remain testable: business functions should prefer explicit parameters and injectable `stdout` / `stderr` handlers instead of depending directly on global process state.
- This project is still under active development, so historical compatibility shims are not required. If a command structure or package boundary is poorly shaped, refactor it directly into a clearer architecture.

## Directory Change Conventions

- When adding a new command, prefer placing it in an independent module under `src/`, then register it from the CLI entry point.
- Full Workspace startup, the shared Node server, database initialization, and local HTTP serving do not belong in CLI commands.
- When changing command behavior, update or add tests accordingly, and ensure `pnpm --filter @provon/cli test` and `pnpm --filter @provon/cli typecheck` pass.
