/**
 * tsc does not copy the hand-vendored generated protobuf module
 * (src/otlp/generated/*.js + *.d.ts) into dist because the package does not
 * enable allowJs. Mirror that directory into dist after the TypeScript build so
 * the published/exported build contains the trace root.
 */
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(here, '../src/otlp/generated');
const destination = resolve(here, '../dist/otlp/generated');

mkdirSync(destination, { recursive: true });
cpSync(source, destination, { recursive: true });
process.stdout.write('Copied generated OTLP trace root into dist/otlp/generated\n');
