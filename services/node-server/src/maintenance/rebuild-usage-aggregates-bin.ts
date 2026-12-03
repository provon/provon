#!/usr/bin/env node
import { runUsageAggregateRebuildCli } from './rebuild-usage-aggregates.js';

try {
  await runUsageAggregateRebuildCli(process.argv.slice(2));
} catch (error) {
  console.error(
    'provon usage-aggregate rebuild failed:',
    error instanceof Error ? error.message : String(error),
  );
  process.exitCode = 1;
}
