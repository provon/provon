import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';
import { sourceImportSpecifiers, testSourceImportViolations } from '../tooling/test-boundaries.js';

/**
 * Verifies that every import specifier points at something that exists.
 *
 * Two kinds are checked, because renaming a module has repeatedly broken one
 * while the other stayed green:
 *
 *   1. `@provon/<pkg>/<subpath>` deep imports, resolved against that package's
 *      built `dist/`. tsc leaves output for deleted sources behind, so a stale
 *      path can keep resolving against an orphaned .d.ts until someone builds
 *      clean. Run this after a build for it to mean anything.
 *   2. Relative imports, resolved against source. These carry no `@provon/`
 *      specifier, so a check keyed on package names cannot see them — whether
 *      they climb into another package (mostly from tests) or stay within one.
 *
 * Both halves come from real breakage. The relative case originally covered
 * only `../packages/...`, and a directory rename inside a single package then
 * broke three intra-package imports that this check passed straight over;
 * only `tsc` caught them.
 *
 * The scan covers the whole repository rather than a list of source roots:
 * previous breakage lived in `cli/`, `scripts/` and the `workbench` directories
 * under `services`, all of which sat outside the roots being checked at
 * the time.
 */
const generatedDirectories = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.turbo',
  '.svelte-kit',
  '.wrangler',
  '.generated',
  'generated',
  '.vite',
  '.provon',
]);
const sourceExtensions = ['.ts', '.tsx', '.js', '.mjs', '.svelte'] as const;
const violations: string[] = [];

const files = listFiles(repositoryRoot, {
  extensions: sourceExtensions,
  excludeDirectory: (directory) =>
    generatedDirectories.has(basename(directory)) ||
    directory === resolve(repositoryRoot, 'release'),
});

const deepImport = /^@provon\/([a-z0-9-]+)\/([A-Za-z0-9/_.-]+)$/;
// `[^;]*?` rather than `[^;\n]*?`: multi-line named imports are the common
// shape for anything with more than one specifier, and a newline-anchored
// pattern silently skips every one of them.
const relativeImport =
  /(?:^|\s)(?:import|export)\b[^;]*?from\s*['"](\.\.?\/[A-Za-z0-9/_.-]+?)['"]/gm;
const unresolved = new Map<string, Set<string>>();
let deepImportCount = 0;
let relativeImportCount = 0;

for (const file of files) {
  const contents = readFileSync(file, 'utf8');
  const location = relative(repositoryRoot, file);
  violations.push(...testSourceImportViolations(location, contents));
  // Codegen emits import statements inside template literals. Those name paths
  // relative to the generated file's future home, not to this one.
  const emitsCode = contents.includes('`import ') || contents.includes("'import ");

  for (const specifier of sourceImportSpecifiers(location, contents)) {
    const match = deepImport.exec(specifier);
    if (!match) continue;
    const packageName = match[1]!;
    const subpath = match[2]!;
    // Asset imports (.sql, .json, .css) are resolved from source by bundler
    // plugins rather than emitted to dist, so they are out of scope.
    if (/\.[a-z]+$/.test(subpath) && !subpath.endsWith('.js')) continue;
    const packageRoot = resolve(repositoryRoot, 'packages', packageName);
    const distributionRoot = resolve(packageRoot, 'dist');
    if (!existsSync(distributionRoot)) continue;
    deepImportCount += 1;
    const resolvesDirectly = ['.d.ts', '.js', '/index.d.ts'].some((suffix) =>
      isFile(resolve(distributionRoot, subpath + suffix)),
    );
    const resolvesThroughExports = packageExportTargets(packageRoot, subpath).some((target) =>
      isFile(resolve(packageRoot, target)),
    );
    if (!resolvesDirectly && !resolvesThroughExports) {
      if (!unresolved.has(specifier)) unresolved.set(specifier, new Set());
      unresolved.get(specifier)!.add(location);
    }
  }

  for (const match of contents.matchAll(relativeImport)) {
    // The regex only matches with its capture group populated.
    const specifier = match[1]!;
    if (emitsCode) continue;
    // Non-JS assets are resolved by bundler plugins, not by path on disk.
    if (/\.[a-z]+$/.test(specifier) && !specifier.endsWith('.js')) continue;
    relativeImportCount += 1;
    const target = resolve(dirname(file), specifier);
    // TypeScript sources import each other with the emitted .js extension, and
    // some targets exist only as ambient .d.ts declarations.
    const withoutExtension = target.replace(/\.js$/, '');
    const resolves =
      isFile(target) ||
      ['.ts', '.tsx', '.d.ts', '.js'].some((suffix) => isFile(withoutExtension + suffix)) ||
      ['index.ts', 'index.tsx', 'index.d.ts'].some((name) => isFile(resolve(target, name))) ||
      isDirectory(target);
    if (!resolves) violations.push(`${location} imports missing ${specifier}`);
  }
}

for (const [specifier, locations] of unresolved) {
  const sample = [...locations].slice(0, 4).join(', ');
  violations.push(`${specifier} does not resolve in dist (imported by ${sample})`);
}

checkForbiddenImports();

/**
 * Enforces import rules that exist to keep a bundle small or a boundary intact,
 * rather than to keep a path resolvable.
 *
 * These were previously asserted by reading the module's own source as a raw
 * string inside a unit test and grepping it. That broke on reformatting, passed
 * when an import merely moved to a sibling file, and put an architectural rule
 * somewhere nobody would look for one. Import rules belong with the other import
 * checks.
 */
function checkForbiddenImports(): void {
  const rules: {
    readonly rule: string;
    /** Files the rule applies to, relative to the repository root. */
    readonly appliesTo: readonly string[];
    /** Import specifiers those files must not pull in. */
    readonly forbidden: readonly string[];
    readonly because: string;
  }[] = [
    {
      rule: 'worker-d1-meta-db-schema',
      appliesTo: [
        'services/cloudflare/src/platform/d1/meta-db.ts',
        'services/cloudflare/src/api/composition.ts',
      ],
      forbidden: ['@provon/meta-store/schema/index', '@provon/meta-store/db/meta-db'],
      because:
        'the Worker bundle must reach D1 through platform/d1/meta-db.ts, which binds only the ' +
        'relational-query subset; importing the full schema barrel or the libSQL handle pulls ' +
        'every table into the Worker bundle',
    },
  ];

  for (const { rule, appliesTo, forbidden, because } of rules) {
    for (const location of appliesTo) {
      const path = resolve(repositoryRoot, location);
      if (!isFile(path)) {
        violations.push(`[${rule}] ${location} does not exist; update or remove the rule`);
        continue;
      }
      const contents = readFileSync(path, 'utf8');
      for (const specifier of forbidden) {
        // Value imports only: a `import type` erases at compile time and so
        // cannot widen the bundle.
        const pattern = new RegExp(
          String.raw`(?:^|\s)(?:import|export)\s+(?!type\b)[^;]*?['"]` +
            specifier.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`) +
            String.raw`['"]`,
          'm',
        );
        if (pattern.test(contents)) {
          violations.push(`[${rule}] ${location} imports ${specifier}: ${because}`);
        }
      }
    }
  }
}

if (violations.length > 0) {
  console.error('Import resolution check failed:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(
    `Imports OK (${deepImportCount} package, ${relativeImportCount} relative, ` +
      `${files.length} files scanned).`,
  );
}

function packageExportTargets(packageRoot: string, subpath: string): string[] {
  const manifestPath = resolve(packageRoot, 'package.json');
  if (!isFile(manifestPath)) return [];

  let exportsField: unknown;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { exports?: unknown };
    exportsField = manifest.exports;
  } catch {
    return [];
  }
  if (!exportsField || typeof exportsField !== 'object' || Array.isArray(exportsField)) return [];

  const key = `./${subpath}`;
  const entries = Object.entries(exportsField as Record<string, unknown>);
  const targets: string[] = [];
  for (const [pattern, value] of entries) {
    const wildcard = exportWildcard(pattern, key);
    if (pattern !== key && wildcard === null) continue;
    collectExportTargets(value, wildcard ?? '', targets);
  }
  return targets;
}

function exportWildcard(pattern: string, key: string): string | null {
  const wildcardIndex = pattern.indexOf('*');
  if (wildcardIndex < 0) return null;
  const prefix = pattern.slice(0, wildcardIndex);
  const suffix = pattern.slice(wildcardIndex + 1);
  if (!key.startsWith(prefix) || !key.endsWith(suffix)) return null;
  return key.slice(prefix.length, key.length - suffix.length);
}

function collectExportTargets(value: unknown, wildcard: string, targets: string[]): void {
  if (typeof value === 'string') {
    targets.push(value.replaceAll('*', wildcard));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectExportTargets(item, wildcard, targets);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const target of Object.values(value as Record<string, unknown>)) {
    collectExportTargets(target, wildcard, targets);
  }
}

function isFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

function isDirectory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}
