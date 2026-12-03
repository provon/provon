#!/usr/bin/env node
/**
 * Management entry point for the Worker replay core in
 * services/cloudflare/src/telemetry-pipeline/queue-exhaustion/replay-core.ts.
 *
 * Preview (default): reads manifest JSON files from a local mirror directory,
 * validates hashes against sibling preserved blobs, and prints the plan without
 * sending anything. `--apply` requires queue-binding adapters supplied by a
 * Worker/maintenance runtime; this local CLI intentionally has no production
 * credentials and refuses apply mode until an adapter factory is wired.
 *
 * Local mirror layout (relative to --dir):
 *   manifests/<role>/<messageId>.json
 *   blobs/<role>/<messageId>.bin
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  planReplay,
  type ExhaustionReplayBlobReader,
  type ExhaustionReplayRecordStore,
  type ReplayManifestEntry,
  type ExhaustionReplayRecord,
  type ExhaustionRole,
} from '../../services/cloudflare/src/telemetry-pipeline/queue-exhaustion/replay-core.js';

interface CliOptions {
  apply: boolean;
  force: boolean;
  dir: string;
  role?: ExhaustionRole;
  messageId?: string;
}

export function parseCliArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    apply: false,
    force: false,
    dir: process.env.PROVON_EXHAUSTION_MANIFEST_DIR ?? 'queue-exhaustion',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') options.apply = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--role') {
      const value = argv[++index];
      if (
        value === 'ingest' ||
        value === 'gateway-telemetry' ||
        value === 'telemetry-summary' ||
        value === 'invalid-ingest'
      ) {
        options.role = value;
      }
    } else if (arg === '--message-id') {
      const value = argv[++index];
      if (value) options.messageId = value;
    } else if (arg === '--dir') {
      const value = argv[++index];
      if (value) options.dir = value;
    }
  }
  return options;
}

function listManifestFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith('.json')) out.push(full);
    }
  };
  walk(join(dir, 'manifests'));
  return out;
}

function localStore(dir: string): ExhaustionReplayRecordStore {
  return {
    async list(): Promise<ReplayManifestEntry[]> {
      return listManifestFiles(dir).map((file) => ({
        manifestKey: relative(dir, file),
        record: JSON.parse(readFileSync(file, 'utf8')) as ExhaustionReplayRecord,
      }));
    },
    async update() {
      throw new Error('local preview store cannot persist replay state; use the Worker adapter');
    },
  };
}

function localBlobReader(dir: string): ExhaustionReplayBlobReader {
  return {
    async read(blobKey: string): Promise<Uint8Array | null> {
      const suffix = blobKey.replace(/^queue-exhaustion\//, '');
      const full = join(dir, suffix);
      try {
        return new Uint8Array(readFileSync(full));
      } catch {
        return null;
      }
    },
  };
}

export async function main(argv: readonly string[]): Promise<number> {
  const options = parseCliArgs(argv);
  if (options.apply) {
    console.error(
      'apply mode requires Worker queue-binding adapters; local CLI has no credentials. ' +
        'Run the replay core from the maintenance runtime after binding wiring lands.',
    );
    return 2;
  }
  const store = localStore(options.dir);
  const entries = await store.list();
  const plans = await planReplay(entries, localBlobReader(options.dir), options);
  for (const plan of plans) {
    const { record } = plan.entry;
    console.log(
      `[${plan.decision.action}] ${record.role} ${record.messageId} :: ${plan.decision.reason}`,
    );
  }
  const sendable = plans.filter((plan) => plan.decision.action === 'send').length;
  console.log(
    `preview complete: ${plans.length} manifests, ${sendable} sendable, ` +
      `${plans.filter((p) => p.decision.action === 'skip-poison').length} poison-skipped, ` +
      `${plans.filter((p) => p.decision.action === 'invalid').length} invalid`,
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error);
      process.exit(1);
    },
  );
}
