/**
 * Cycle check for packages/api.
 *
 * Runtime dependency cycles fail: value imports, re-exports and dynamic imports execute
 * at module load and can deadlock ES module initialization. `import type` / `export type`
 * edges are erased at emit, so cycles formed solely from those edges are listed as
 * informational notes rather than failures; the source-level type fix still removes the
 * back-edge whenever a neutral module can own the shared type.
 *
 * Reports:
 *  1. runtime module-level cycles across top-level modules.
 *  2. runtime file-level cycles within a module.
 *  3. type-only cycles, non-blocking and visible in the output for follow-up.
 */
import path from 'node:path';
import { repositoryRoot } from '../tooling/repository.js';
import { analyzeApiCycleGraph } from '../tooling/api-cycle-graph.js';

const SRC_ROOT = path.join(repositoryRoot, 'packages/api/src');

function relativeOf(filePath: string): string {
  return path.relative(SRC_ROOT, filePath);
}

function printFileCycles(label: string, cycles: string[]): void {
  for (const cycle of cycles) {
    const rendered = cycle.split(' -> ').map(relativeOf).join(' -> ');
    console.error(`✗ ${label}: ${rendered}`);
  }
}

const report = analyzeApiCycleGraph(SRC_ROOT);

if (report.runtimeModuleCycles.length > 0 || report.runtimeFileCycles.length > 0) {
  for (const cycle of report.runtimeModuleCycles) {
    console.error(`✗ runtime module-level cycle: ${cycle}`);
  }
  printFileCycles('runtime file-level cycle', report.runtimeFileCycles);
  console.error(
    `\ncheck:api-cycles failed: ${
      report.runtimeModuleCycles.length + report.runtimeFileCycles.length
    } runtime cycle(s)`,
  );
  process.exit(1);
}

console.log('✓ no runtime module-level cycles');
console.log('✓ no runtime file-level cycles');

for (const cycle of report.typeOnlyModuleCycles) {
  console.log(`ℹ type-only module cycle (erased at runtime, non-blocking): ${cycle}`);
}
for (const cycle of report.typeOnlyFileCycles) {
  const rendered = cycle.split(' -> ').map(relativeOf).join(' -> ');
  console.log(`ℹ type-only file cycle (erased at runtime, non-blocking): ${rendered}`);
}

console.log(
  `scanned ${report.scannedFileCount} files across ${report.moduleCount} top-level modules`,
);
