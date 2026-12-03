#!/usr/bin/env node
/**
 * Export the read-only price feed derived from the in-repo catalog.
 *
 * This script does NOT fetch upstream prices. It reads MODEL_PRICES already
 * generated under packages/model-pricing/src/catalog/ and prints the normalized
 * per-1M-USD feed as JSON.
 *
 * Usage:
 *   node scripts/gateway/export-price-feed.ts                # stdout
 *   node scripts/gateway/export-price-feed.ts --out FILE     # write to FILE
 */
import { writeFile } from 'node:fs/promises';
import { buildPriceFeed } from '../../packages/model-pricing/src/price-feed.js';

const args = process.argv.slice(2);
let outPath: string | null = null;
for (let i = 0; i < args.length; i++) {
  const value = args[i + 1];
  if (args[i] === '--out' && value) {
    outPath = value;
    i++;
  }
}

const feed = buildPriceFeed();
const json = JSON.stringify(feed, null, 2);

if (outPath) {
  await writeFile(outPath, json + '\n', 'utf8');
  process.stderr.write(
    `Wrote price feed (version ${feed.version}, ${feed.models.length} models) to ${outPath}\n`,
  );
} else {
  process.stdout.write(json + '\n');
}
