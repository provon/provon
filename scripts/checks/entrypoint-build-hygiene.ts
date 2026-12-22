import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import ts from 'typescript';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';
import { isTestSource } from '../tooling/test-boundaries.js';

/**
 * Keeps test-only sources out of deployable entrypoint programs.
 *
 * Rule 1: a compiled production file must not import a test framework.
 * Rule 2: a compiled file imported only by tests is test-only in disguise.
 * Rule 3: the real tsconfig program (`fileNames`) must contain no file
 * classified test-only by `scripts/tooling/test-boundaries.ts`. Output files
 * under `dist/` are covered by the workspace-dependencies check instead.
 */
const entrypoints = [
  'cli',
  'mcp',
  'dsh',
  'desktop',
  'services/node-server',
  'services/cloudflare',
] as const;

const testOnlyImports = ['vitest', '@jest/globals', 'node:test'] as const;

const generatedDirectories = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.svelte-kit',
  '.wrangler',
  '.turbo',
  '.provon',
  '.generated',
]);

const sourceExtensions = ['.ts', '.tsx'] as const;
const violations: string[] = [];

let scanned = 0;

for (const entrypoint of entrypoints) {
  const sourceRoot = resolve(repositoryRoot, entrypoint, 'src');

  // Rule 3: actual program fileNames, not a hand-read exclude glob.
  const configPath = resolve(repositoryRoot, entrypoint, 'tsconfig.json');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    violations.push(`${entrypoint}/tsconfig.json cannot be read`);
  } else {
    const parsed = ts.parseJsonConfigFileContent(
      configFile.config,
      ts.sys,
      resolve(repositoryRoot, entrypoint),
    );
    for (const compiledFile of parsed.fileNames) {
      if (isTestSource(compiledFile)) {
        violations.push(
          `${relative(repositoryRoot, compiledFile)} is compiled into the ${entrypoint} build`,
        );
      }
    }
  }

  const files = listFiles(sourceRoot, {
    extensions: sourceExtensions,
    excludeDirectory: (directory) => generatedDirectories.has(basename(directory)),
  });

  /** Compiled files, and who imports each, so test-only modules stand out. */
  const compiled = files.filter((file) => !isTestSource(file));
  const importedByTest = new Set<string>();
  const importedByProduction = new Set<string>();

  for (const file of files) {
    const contents = readFileSync(file, 'utf8');
    const fromTest = isTestSource(file);
    for (const target of resolveLocalImports(file, contents)) {
      if (fromTest) importedByTest.add(target);
      else importedByProduction.add(target);
    }
  }

  for (const file of compiled) {
    scanned += 1;
    const location = relative(repositoryRoot, file);

    const contents = readFileSync(file, 'utf8');
    for (const specifier of testOnlyImports) {
      if (!importsModule(contents, specifier)) continue;
      violations.push(
        `${location} imports "${specifier}" but is compiled into the ${entrypoint} build; ` +
          `move it beside its owning test as a *.test.ts, __fixtures__/ or __mocks__/ module`,
      );
    }

    if (isEntrypointModule(file, sourceRoot)) continue;
    if (!importedByTest.has(file) || importedByProduction.has(file)) continue;
    violations.push(
      `${location} is imported only by tests yet compiles into the ${entrypoint} build; ` +
        `move it beside its owning test as a *.test.ts, __fixtures__/ or __mocks__/ module`,
    );
  }
}

if (violations.length > 0) {
  console.error('Test-only code found in deployable entrypoint builds:\n');
  for (const violation of violations) console.error(`  - ${violation}`);
  console.error(`\n${violations.length} violation(s).`);
  process.exit(1);
}

console.log(`Entrypoint build hygiene OK (${scanned} files scanned).`);

function importsModule(contents: string, specifier: string): boolean {
  const quoted = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`from\\s+['"]${quoted}['"]|require\\(\\s*['"]${quoted}['"]`).test(contents);
}

/**
 * Absolute paths of the in-package modules a file imports.
 *
 * Specifiers are written `./x.js` but resolve to `./x.ts` on disk, so the `.js`
 * extension is mapped back to source before the path is reported.
 */
function resolveLocalImports(file: string, contents: string): string[] {
  const targets: string[] = [];
  const pattern = /(?:from|import)\s*\(?\s*['"](\.[^'"]*)['"]/g;

  for (const match of contents.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const resolved = resolve(dirname(file), specifier);
    for (const candidate of sourceCandidates(resolved)) {
      if (existsSync(candidate)) {
        targets.push(candidate);
        break;
      }
    }
  }

  return targets;
}

function sourceCandidates(resolved: string): string[] {
  const withoutJs = resolved.replace(/\.js$/, '');
  return [
    `${withoutJs}.ts`,
    `${withoutJs}.tsx`,
    resolved,
    resolve(withoutJs, 'index.ts'),
    resolve(withoutJs, 'index.tsx'),
  ];
}

/**
 * Process entrypoints and framework-loaded modules have no importer inside
 * `src/`, so "imported only by tests" cannot distinguish them from test
 * support. They are reached by `package.json` bin/exports, a bundler, or a
 * runtime convention instead.
 */
function isEntrypointModule(file: string, sourceRoot: string): boolean {
  const withinSource = relative(sourceRoot, file);
  if (!withinSource.includes('/')) return true;
  return /(^|\/)platform\//.test(withinSource) || /(^|\/)entry\.ts$|-entry\.ts$/.test(withinSource);
}
