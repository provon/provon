#!/usr/bin/env node
// Lightweight hook entry — bundled alongside the main CLI. Imports only node
// builtins + agent-hooks/runtime/** so cold start stays near the node floor —
// no commander / full CLI tree.
//
// Invoked by the installed hook as:
//   PROVON_TRACE_CONFIG='{...}' provon ingest trace <source> <hookName>
// (tracing is on by default; set PROVON_TRACE_DISABLE=1 to opt out)
//
// We deliberately do NOT call process.exit: ingest is async HTTP, and exiting
// early would drop in-flight requests. Let the event loop drain naturally.

import { dispatch } from './runtime/dispatch.js';

void dispatch(process.argv.slice(2)).catch(() => undefined);
