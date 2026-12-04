#!/usr/bin/env node
// Thin shebang entry — keeps `cli.ts` testable without spawning a subprocess.
import { runCli } from './cli.js';

const code = await runCli(process.argv.slice(2));
// Do not call process.exit here: stdout writes to a pipe are asynchronous and
// an immediate exit truncates large JSON envelopes. Setting the code lets Node
// flush pending writes before the event loop drains.
process.exitCode = code;
