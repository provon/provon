#!/usr/bin/env node
// Publish the cli, dsh and mcp entrypoints as self-contained npm packages.
// Run from the repository root: pnpm release:npm [-- --dry-run]
//
// Workspace packages cannot be published as dependencies: they are not on the
// registry and `npm publish` keeps the `workspace:` protocol verbatim. The
// bundle therefore inlines every `@provon/*` import, keeps npm packages
// external, and stages a manifest whose dependencies are installable on their
// own.
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { build, type Plugin } from 'esbuild';
import { repositoryRoot } from '../tooling/repository.js';

interface PackageManifest {
  name: string;
  version: string;
  type?: string;
  bin?: Record<string, string>;
  main?: string;
  types?: string;
  exports?: Record<string, { types?: string; import?: string } | string>;
  files?: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  publishConfig?: Record<string, string>;
  [key: string]: unknown;
}

interface EntryPoint {
  name: string;
  source: string;
  isBin: boolean;
}

const packages = [
  { directory: 'cli', filter: '@provon/cli' },
  { directory: 'dsh', filter: '@provon/dsh' },
  { directory: 'mcp', filter: '@provon/mcp-server' },
  { directory: 'sdk/typescript', filter: '@provon/sdk' },
] as const;

const dryRun = process.argv.includes('--dry-run');

function run(command: string, args: string[]): void {
  console.log(`> ${command} ${args.join(' ')}`);
  execFileSync(command, args, { cwd: repositoryRoot, stdio: 'inherit' });
}

function externalizeNpmPackages(): Plugin {
  return {
    name: 'externalize-npm-packages',
    setup(builder) {
      builder.onResolve({ filter: /^[^./]/ }, (args) =>
        args.path.startsWith('@provon/') ? undefined : { external: true },
      );
    },
  };
}

function readManifest(directory: string): PackageManifest {
  return JSON.parse(
    readFileSync(path.join(repositoryRoot, directory, 'package.json'), 'utf8'),
  ) as PackageManifest;
}

function entryPoints(directory: string, manifest: PackageManifest): EntryPoint[] {
  const outputs = [
    ...Object.values(manifest.bin ?? {}).map((output) => ({ output, isBin: true })),
    { output: manifest.main ?? './dist/index.js', isBin: false },
  ];
  const entries = new Map<string, EntryPoint>();
  for (const { output, isBin } of outputs) {
    const relativeOutput = output.replace(/^\.\//, '');
    const name = path.basename(relativeOutput, '.js');
    const source = relativeOutput.replace(/^dist\//, 'src/').replace(/\.js$/, '.ts');
    if (entries.has(name)) continue;
    const sourcePath = path.join(repositoryRoot, directory, source);
    if (!existsSync(sourcePath)) {
      throw new Error(`${directory}: missing bundle entry ${source}`);
    }
    entries.set(name, { name, source: sourcePath, isBin });
  }
  return [...entries.values()];
}

function externalPackageName(specifier: string): string | null {
  if (specifier.startsWith('node:') || builtinModules.includes(specifier)) return null;
  if (specifier.startsWith('.')) return null;
  const segments = specifier.split('/');
  return specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]!;
}

function assertBundleImports(manifest: PackageManifest, outputs: string[]): void {
  for (const output of outputs) {
    if (!output.endsWith('.js')) continue;
    const contents = readFileSync(output, 'utf8');
    if (/['"]@provon\//.test(contents)) {
      throw new Error(`${manifest.name}: bundle still imports a workspace package (${output})`);
    }
  }
}

/** Declaration files must resolve on their own, like the runtime bundle. */
function assertDeclarationsAreSelfContained(directory: string, manifest: PackageManifest): void {
  const exportTypes = manifest.exports?.['.'];
  const declaredTypes =
    (typeof exportTypes === 'object' ? exportTypes.types : undefined) ??
    manifest.types ??
    './dist/index.d.ts';
  const entry = path.resolve(repositoryRoot, directory, declaredTypes);
  const dependencies = new Set(Object.keys(manifest.dependencies ?? {}));
  const visited = new Set<string>();
  const queue = [entry];
  const violations: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file) || !existsSync(file)) continue;
    visited.add(file);
    const contents = readFileSync(file, 'utf8');
    for (const match of contents.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1]!;
      if (specifier.startsWith('.')) {
        queue.push(path.resolve(path.dirname(file), specifier.replace(/\.js$/, '.d.ts')));
        continue;
      }
      const packageName = externalPackageName(specifier);
      if (packageName && packageName.startsWith('@provon/')) {
        violations.push(`${path.relative(repositoryRoot, file)} references ${specifier}`);
      } else if (packageName && !dependencies.has(packageName)) {
        violations.push(
          `${path.relative(repositoryRoot, file)} references undeclared ${packageName}`,
        );
      }
    }
  }
  if (violations.length > 0) {
    throw new Error(
      `${manifest.name}: declarations are not self-contained:\n${violations.join('\n')}`,
    );
  }
}

function copyDeclarations(distDirectory: string, stageDist: string): void {
  if (!existsSync(distDirectory)) return;
  for (const entry of readdirSync(distDirectory, { withFileTypes: true })) {
    const source = path.join(distDirectory, entry.name);
    const target = path.join(stageDist, entry.name);
    if (entry.isDirectory()) {
      copyDeclarations(source, target);
      continue;
    }
    if (entry.name.endsWith('.d.ts') || entry.name.endsWith('.d.ts.map')) {
      mkdirSync(path.dirname(target), { recursive: true });
      cpSync(source, target);
    }
  }
}

async function publishPackage(directory: string, filter: string): Promise<void> {
  console.log(`\n=== ${filter} ===`);
  run('corepack', ['pnpm', '--filter', filter, 'run', 'build']);

  const manifest = readManifest(directory);
  const packageRoot = path.join(repositoryRoot, directory);
  const stageRoot = path.join(repositoryRoot, 'dist', 'npm', directory);
  const stageDist = path.join(stageRoot, 'dist');
  rmSync(stageRoot, { recursive: true, force: true });
  mkdirSync(stageDist, { recursive: true });

  const entries = entryPoints(directory, manifest);
  const result = await build({
    absWorkingDir: repositoryRoot,
    entryPoints: Object.fromEntries(entries.map((entry) => [entry.name, entry.source])),
    outdir: stageDist,
    bundle: true,
    splitting: entries.length > 1,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: true,
    metafile: true,
    logLevel: 'warning',
    plugins: [externalizeNpmPackages()],
  });

  const outputs = Object.keys(result.metafile.outputs).map((output) =>
    path.resolve(repositoryRoot, output),
  );
  assertBundleImports(manifest, outputs);

  const dependencies = new Set(Object.keys(manifest.dependencies ?? {}));
  const missing = new Set<string>();
  for (const output of Object.values(result.metafile.outputs)) {
    for (const imported of output.imports ?? []) {
      if (!imported.external) continue;
      const packageName = externalPackageName(imported.path);
      if (packageName && !dependencies.has(packageName)) missing.add(packageName);
    }
  }
  if (missing.size > 0) {
    throw new Error(
      `${manifest.name}: bundle imports undeclared packages: ${[...missing].sort().join(', ')}`,
    );
  }

  for (const entry of entries) {
    if (entry.isBin) chmodSync(path.join(stageDist, `${entry.name}.js`), 0o755);
  }

  copyDeclarations(path.join(packageRoot, 'dist'), stageDist);
  assertDeclarationsAreSelfContained(directory, manifest);

  for (const file of manifest.files ?? []) {
    if (file === 'dist' || file.startsWith('dist/')) continue;
    cpSync(path.join(packageRoot, file), path.join(stageRoot, file), { recursive: true });
  }
  cpSync(path.join(repositoryRoot, 'LICENSE'), path.join(stageRoot, 'LICENSE'));

  const published: PackageManifest = { ...manifest };
  delete published.devDependencies;
  // Every @provon/* workspace package is inlined into the bundle above and is
  // not published to the registry. Drop its `workspace:*` specifiers so the
  // staged manifest only carries installable third-party dependencies.
  if (published.dependencies) {
    for (const name of Object.keys(published.dependencies)) {
      if (name.startsWith('@provon/')) delete published.dependencies[name];
    }
  }
  published.publishConfig = { ...manifest.publishConfig, access: 'public' };
  writeFileSync(path.join(stageRoot, 'package.json'), `${JSON.stringify(published, null, 2)}\n`);

  run('npm', ['publish', stageRoot, '--access', 'public', ...(dryRun ? ['--dry-run'] : [])]);
  console.log(`${manifest.name}@${manifest.version} ${dryRun ? 'validated' : 'published'}.`);
}

for (const published of packages) {
  await publishPackage(published.directory, published.filter);
}
