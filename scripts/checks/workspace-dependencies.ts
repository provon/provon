import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from '../tooling/files.js';
import ts from 'typescript';
import { isTestSource } from '../tooling/test-boundaries.js';
import { repositoryRoot } from '../tooling/repository.js';

/**
 * Verifies that every declared `@provon/*` dependency is actually imported, and
 * that every imported one is declared.
 *
 * Both halves are load-bearing, and neither was covered before.
 *
 * An undeclared-but-imported dependency is caught by `tsc` eventually, but only
 * once the import exists; it fails late and confusingly, usually as a stale
 * `dist` resolution rather than a missing dependency.
 *
 * An unused-but-declared dependency fails nothing at all, which is why ten of
 * them accumulated. They are not harmless: a workspace dependency is also a
 * `tsc -b` project reference and a pnpm graph edge, so it slows builds, and it
 * misrepresents the architecture. A package can declare a dependency its own
 * documented boundary forbids without importing a single symbol from it. Read as
 * documentation, the manifest then claims a violation that the code never committed.
 *
 * Package roles are stated in AGENTS.md; this checks that the manifests do not
 * contradict them.
 */
interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const workspaceRoots = ['packages', 'services'];
const sourceExtensions = ['.ts', '.tsx', '.svelte', '.js', '.mjs'];
const violations: string[] = [];

const packageDirectories: string[] = [];
for (const root of workspaceRoots) {
  const rootPath = path.join(repositoryRoot, root);
  for (const file of listFiles(rootPath, { extensions: ['.json'] })) {
    if (path.basename(file) !== 'package.json') continue;
    // Only a workspace member's own manifest, not nested fixtures or dist copies.
    if (path.dirname(path.dirname(file)) !== rootPath) continue;
    packageDirectories.push(path.dirname(file));
  }
}
packageDirectories.push(path.join(repositoryRoot, 'cli'));
packageDirectories.push(path.join(repositoryRoot, 'mcp'));
packageDirectories.push(path.join(repositoryRoot, 'dsh'));

for (const directory of packageDirectories) {
  const manifestPath = path.join(directory, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  const own = manifest.name;
  const declared = new Set(
    [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ].filter((name) => name.startsWith('@provon/')),
  );

  const imported = new Set<string>();
  for (const file of listFiles(directory, {
    extensions: sourceExtensions,
    excludeDirectory: (candidate) =>
      ['node_modules', 'dist', 'build', '.svelte-kit', '.wrangler', 'coverage'].includes(
        path.basename(candidate),
      ),
  })) {
    const contents = readFileSync(file, 'utf8');
    // Only real module specifiers count. Matching bare `@provon/x` anywhere
    // reads prose as code: these packages explain their boundaries in comments,
    // naming the very packages they must NOT depend on, and a loose scan turns
    // every such sentence into a fake undeclared dependency.
    for (const pattern of [
      /(?:^|\s)(?:import|export)\b[^;]*?from\s*['"](@provon\/[a-z0-9-]+)[^'"]*['"]/gm,
      /\bimport\s*\(\s*['"](@provon\/[a-z0-9-]+)[^'"]*['"]\s*\)/g,
      /\brequire\s*\(\s*['"](@provon\/[a-z0-9-]+)[^'"]*['"]\s*\)/g,
      /(?:^|\s)import\s+['"](@provon\/[a-z0-9-]+)[^'"]*['"]/gm,
    ]) {
      for (const match of contents.matchAll(pattern)) imported.add(match[1]!);
    }
  }

  const location = path.relative(repositoryRoot, manifestPath);
  for (const dependency of declared) {
    if (dependency === own) continue;
    if (!imported.has(dependency)) {
      violations.push(`${location} declares ${dependency} but never imports it`);
    }
  }
  for (const dependency of imported) {
    if (dependency === own) continue;
    if (!declared.has(dependency)) {
      violations.push(`${location} imports ${dependency} without declaring it`);
    }
  }
}

/**
 * Test-only sources must not enter a production build.
 *
 * Classification lives in `scripts/tooling/test-boundaries.ts` (`isTestSource`):
 * `*.test`/`*.spec` files and the `__tests__`, `__fixtures__`, `__mocks__`, and
 * `test` directories. The check reads the real tsconfig program (`fileNames`)
 * and compiled output rather than trusting a hand-maintained exclude glob.
 */
for (const directory of packageDirectories) {
  const sourceRoot = path.join(directory, 'src');
  if (!existsSync(sourceRoot)) continue;
  const configPath = path.join(directory, 'tsconfig.json');
  const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
  if (configFile.error) {
    violations.push(`${path.relative(repositoryRoot, configPath)} cannot be read`);
  } else {
    const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, directory);
    for (const file of config.options.noEmit ? [] : config.fileNames) {
      if (isTestSource(file)) {
        violations.push(`${path.relative(repositoryRoot, file)} is included in a production build`);
      }
    }
    const outDir = config.options.outDir;
    if (outDir && existsSync(outDir)) {
      for (const file of listFiles(outDir, { extensions: ['.js', '.mjs', '.cjs'] })) {
        if (isTestSource(file)) {
          violations.push(
            `${path.relative(repositoryRoot, file)} is test-only code in production output`,
          );
        }
      }
    }
  }
}

/**
 * Every workspace package must have its role stated in the root AGENTS.md.
 *
 * The package list is the repo's architecture, and AGENTS.md is where that
 * architecture is written down. Eleven packages were missing from it, including
 * three of the four largest; a boundary nobody has stated is a boundary nobody
 * can enforce, and the phantom dependencies above are what that gap produced.
 */
const rootAgents = readFileSync(path.join(repositoryRoot, 'AGENTS.md'), 'utf8');
for (const directory of packageDirectories) {
  const name = path.basename(directory);
  const parent = path.basename(path.dirname(directory));
  const label = parent === 'packages' ? `packages/${name}` : name;
  if (parent !== 'packages') continue;
  if (!rootAgents.includes(`\`${label}\``)) {
    violations.push(`${label} has no role documented in AGENTS.md`);
  }
}

if (violations.length > 0) {
  console.error('Workspace dependency check failed:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`Workspace dependencies OK (${packageDirectories.length} manifests checked).`);
}
