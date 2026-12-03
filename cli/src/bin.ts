#!/usr/bin/env node
// Thin shebang entry — keeps `cli.ts` testable without spawning a subprocess.
import { runCli } from './cli.js';

const code = await runCli(process.argv.slice(2));
process.exit(code);
