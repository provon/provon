import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Release builds must not trust incremental TypeScript state.
 *
 * Workspace snapshots and checkouts can leave `dist` outputs stale while the
 * `.tsbuildinfo` timestamp is newer than the source files, so `tsc -b` reports
 * the project as up to date and keeps emitting the old JavaScript/declarations.
 * Removing only the build-info files forces a full emit while preserving the
 * package-specific build scripts (generate steps, generated-file copies).
 */
const packagesRoot = join(process.cwd(), 'packages');
let removed = 0;

for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const packageRoot = join(packagesRoot, entry.name);
  for (const candidate of [packageRoot, join(packageRoot, 'dist')]) {
    if (!existsSync(candidate)) continue;
    for (const file of readdirSync(candidate)) {
      if (!file.endsWith('.tsbuildinfo')) continue;
      rmSync(join(candidate, file), { force: true });
      removed += 1;
    }
  }
}

console.log(`reset ${removed} package build-info file(s) for a full rebuild`);
