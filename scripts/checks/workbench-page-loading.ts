import { readFileSync } from 'node:fs';
import { basename, relative, resolve, sep } from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

const appRoot = resolve(repositoryRoot, 'packages/app/src');
const pageComponentName = /(?:Page|Panel)\.svelte$/;
const initialLoadingState = /\blet\s+\w*(?:loading|Loading)\w*\s*=\s*\$state(?:<[^>]+>)?\(true\)/;
const directInitialRead = /^\s*(?:void|await)\s+(?:load|refresh|fetch|get|list)\w*\s*\(/m;
const embeddedInitialLoadExceptions = new Map([
  [
    `workbench${sep}product-modules${sep}observability${sep}components${sep}conversations${sep}ConversationConsole.svelte`,
    'embedded user-detail tabs load their scoped collection on activation',
  ],
  [
    `workbench${sep}product-modules${sep}observability${sep}components${sep}traces${sep}TraceConsole.svelte`,
    'embedded user-detail tabs may use the explicit remote source',
  ],
]);

const violations: string[] = [];
const sourceFiles = listFiles(appRoot, {
  extensions: ['.svelte'],
});
const matchedExceptions = new Set<string>();

for (const file of sourceFiles) {
  const source = readFileSync(file, 'utf8');
  const path = relative(appRoot, file);

  if (pageComponentName.test(basename(file)) && initialLoadingState.test(source)) {
    violations.push(
      `${path}: page-level initial loading must come from route data, not $state(true)`,
    );
  }

  if (embeddedInitialLoadExceptions.has(path)) {
    matchedExceptions.add(path);
    continue;
  }
  for (const block of source.matchAll(/onMount\(\(\)\s*=>\s*\{([\s\S]*?)^\s{2}\}\);/gm)) {
    if (directInitialRead.test(block[1] ?? '')) {
      violations.push(
        `${path}: move initial read loading out of onMount and into the owning route load function`,
      );
    }
  }
}

// A stale exception path silently disables this check for the component it was
// meant to cover, so treat unmatched entries as failures rather than no-ops.
for (const path of embeddedInitialLoadExceptions.keys()) {
  if (!matchedExceptions.has(path)) {
    violations.push(
      `${path}: stale page-loading exception, no such component (update or remove it)`,
    );
  }
}

if (violations.length > 0) {
  console.error('Workbench page-loading check failed:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`checked ${sourceFiles.length} Workbench components for route-owned initial loading`);
}
