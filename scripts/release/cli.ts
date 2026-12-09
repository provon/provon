#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { publishTargets, type PublishAfterTargetHook } from './publish.js';
import { publicSourceProvenance } from './source-provenance.js';
import {
  isWorkbenchBuildEnvironmentCurrent,
  workbenchBuildEnvironment,
} from './workbench-build-environment.js';
import {
  graph,
  loadResources,
  renderConfig,
  sha,
  wrangler,
  order,
  inventory,
  decideDemoSeed,
  planVerifyProbes,
  profileName,
  run,
  verifyIsBlocked,
  type ReleaseGraph,
  type ResourcesFile,
} from './configuration.js';
import { componentOrigin } from './origins.js';

const root = path.resolve(import.meta.dirname, '../..');
const g: ReleaseGraph = graph(root);
const args = process.argv.slice(2);
const command = args.shift() ?? 'plan';

function option(flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

const resources: ResourcesFile = loadResources(root, option('--resources'));
const selected = option('--only')?.split(',') ?? [];
const all = order(g);
const targets = selected.length ? all.filter((c) => selected.includes(c.id)) : all;
if (selected.some((id) => !all.some((c) => c.id === id))) throw new Error('unknown --only target');
const workerDir = path.join(root, command === 'dry-run' ? 'release/dry-run' : 'release/workers');
const bundleFile = path.join(root, 'release/bundle.json');

interface AssetRecord {
  file: string;
  sha256: string;
}

interface ArchiveRecord {
  file: string;
  sha256: string;
  version: string | null;
  platform: string | null;
  kind: string;
  producer: string;
}

interface BundleFile {
  product?: string;
  version?: string;
  pagesApiOrigin?: string;
  pagesBuildEnvironment?: Record<string, string>;
  targets: string[];
  assets: AssetRecord[];
  archives?: ArchiveRecord[];
  createdAt?: string;
  provenance?: unknown;
  [key: string]: unknown;
}

interface PlanEntry {
  id: string;
  name: string;
  config: string;
  missing: string[];
}

function record(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

function assetFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.name !== 'wrangler.toml')
    .flatMap((e) =>
      e.isDirectory() ? assetFiles(path.join(dir, e.name)) : [path.join(dir, e.name)],
    );
}

function checkBundle(): BundleFile {
  if (!fs.existsSync(bundleFile)) throw new Error('run release:build before release');
  const bundle = JSON.parse(fs.readFileSync(bundleFile, 'utf8')) as BundleFile;
  if (bundle.product !== g.release.product || !bundle.assets?.length)
    throw new Error('invalid product bundle');
  if (
    targets.some((c) => c.kind === 'pages') &&
    (bundle.pagesApiOrigin !== componentOrigin(root, g, 'api') ||
      !isWorkbenchBuildEnvironmentCurrent(
        bundle.pagesBuildEnvironment,
        workbenchBuildEnvironment(root, g),
      ))
  )
    throw new Error('Pages build configuration changed; rebuild release assets');
  for (const target of targets)
    if (!bundle.targets.includes(target.id)) throw new Error(`target ${target.id} was not built`);
  for (const asset of bundle.assets)
    if (
      !fs.existsSync(path.join(root, asset.file)) ||
      sha(path.join(root, asset.file)) !== asset.sha256
    )
      throw new Error(`changed/missing release asset ${asset.file}`);
  for (const archive of bundle.archives ?? [])
    if (
      !fs.existsSync(path.join(root, archive.file)) ||
      sha(path.join(root, archive.file)) !== archive.sha256
    )
      throw new Error(`changed/missing release archive ${archive.file}`);
  return bundle;
}

function archiveRecords(): ArchiveRecord[] {
  const dir = path.join(root, 'dist/release');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.tar.gz'))
    .map((file) => {
      const abs = path.join(dir, file);
      const match = file.match(/^provon-(.+)-(darwin|linux|windows)-(amd64|arm64|x86)\.tar\.gz$/);
      const sidecar = abs + '.sha256';
      if (fs.existsSync(sidecar)) {
        const sidecarSha = fs.readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0];
        if (sidecarSha !== sha(abs)) throw new Error(`archive checksum sidecar mismatch ${file}`);
      }
      return {
        file: path.relative(root, abs),
        sha256: sha(abs),
        version: match?.[1] ?? null,
        platform: match ? `${match[2]}-${match[3]}` : null,
        kind: 'node-cli',
        producer: 'scripts/release/package-release.ts',
      };
    });
}

function plan(strict = false, compiled = false): PlanEntry[] {
  return targets.map((c) => {
    const cfg = renderConfig(root, g, c, resources, { strict, compiled });
    return {
      id: c.id,
      name: cfg.data.name ?? '',
      config: path.relative(root, cfg.file),
      missing: cfg.errors,
    };
  });
}

async function main(): Promise<void> {
  if (command === 'plan') {
    console.log(
      JSON.stringify(
        { product: g.release.product, targets: plan(), resourceChanges: false },
        null,
        2,
      ),
    );
    return;
  }
  if (command === 'build' || command === 'dry-run') {
    // Explicit build is separate from publish and consumes installed packages only.
    const pagesOnly = targets.length === 1 && targets[0]?.kind === 'pages';
    const buildCommand = pagesOnly
      ? ['corepack', 'pnpm', 'build:pages']
      : ['corepack', 'pnpm', 'build'];
    const { run } = await import('./configuration.js');
    if (command === 'build') {
      const pages = targets.find((c) => c.kind === 'pages');
      // Pages tooling auto-discovers `wrangler.toml`, so render this deployment's
      // Pages config beside the checked-in example for the build and restore the
      // previous generated file afterwards.
      const generatedFile = path.join(root, 'services/cloudflare/workbench/wrangler.toml');
      const previous = fs.existsSync(generatedFile) ? fs.readFileSync(generatedFile, 'utf8') : null;
      if (pages) {
        const cfg = renderConfig(root, g, pages, resources);
        const { stringify } = await import('smol-toml');
        cfg.data.pages_build_output_dir = 'build';
        fs.writeFileSync(generatedFile, stringify(cfg.data));
      }
      try {
        run(root, buildCommand, {
          env: workbenchBuildEnvironment(root, g),
        });
      } finally {
        if (previous === null) fs.rmSync(generatedFile, { force: true });
        else fs.writeFileSync(generatedFile, previous);
      }
    }
    for (const c of targets.filter((c) => c.kind !== 'pages')) {
      const cfg = renderConfig(root, g, c, resources);
      // Compilation does not need a registered image or remote Container update.
      if (cfg.data.containers) {
        delete cfg.data.containers;
        const { stringify } = await import('smol-toml');
        fs.writeFileSync(cfg.file, stringify(cfg.data));
      }
      wrangler(root, [
        'deploy',
        '--dry-run',
        '--config',
        cfg.file,
        '--outdir',
        path.join(workerDir, c.id),
      ]);
      run(root, ['node', '--check', path.join(workerDir, c.id, 'entry.js')]);
    }
    const dirs = targets.filter((c) => c.kind !== 'pages').map((c) => path.join(workerDir, c.id));
    if (command === 'build') {
      const pagesSrc = path.join(root, 'services/cloudflare/workbench/build');
      const pagesOut = path.join(root, 'release/pages');
      if (fs.existsSync(pagesOut)) fs.rmSync(pagesOut, { recursive: true });
      fs.mkdirSync(pagesOut, { recursive: true });
      fs.cpSync(pagesSrc, pagesOut, { recursive: true });
      fs.writeFileSync(path.join(pagesOut, '_redirects'), '/* /index.html 200\n');
      // A thin Pages Functions gate restores the pre-render auth redirect for
      // protected routes without reintroducing SSR or a SvelteKit server bundle.
      const gateModule = path.join(root, 'packages/api/dist/auth/pages-auth-gate.js');
      const { pagesAuthGateRoutes } = (await import(pathToFileURL(gateModule).href)) as {
        pagesAuthGateRoutes: readonly string[];
      };
      fs.writeFileSync(
        path.join(pagesOut, '_routes.json'),
        JSON.stringify({ version: 1, include: pagesAuthGateRoutes, exclude: [] }, null, 2) + '\n',
      );
      const { build } = await import('esbuild');
      await build({
        stdin: {
          contents: `import { createPagesAuthGate } from ${JSON.stringify(gateModule)};\nexport default createPagesAuthGate();`,
          resolveDir: root,
          loader: 'ts',
        },
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        outfile: path.join(pagesOut, '_worker.js'),
        logLevel: 'warning',
      });
      dirs.push(pagesOut);
      const pages = targets.find((c) => c.kind === 'pages');
      if (pages) renderConfig(root, g, pages, resources);
      const prior = fs.existsSync(bundleFile)
        ? (JSON.parse(fs.readFileSync(bundleFile, 'utf8')) as Partial<BundleFile>)
        : {};
      record(bundleFile, {
        product: g.release.product,
        version: prior.version,
        pagesApiOrigin: componentOrigin(root, g, 'api'),
        pagesBuildEnvironment: workbenchBuildEnvironment(root, g),
        targets: targets.map((c) => c.id),
        createdAt: new Date().toISOString(),
        provenance: {
          producer: 'release:build',
          artifactPolicy:
            'pinned compiled bundle only; publish performs no source build/pack and reads no sibling source checkout',
          source: publicSourceProvenance(
            root,
            g.naming.profile === 'saas' ? 'sibling-public' : 'self',
          ),
        },
        archives: prior.archives ?? [],
        assets: dirs
          .flatMap(assetFiles)
          .map((file) => ({ file: path.relative(root, file), sha256: sha(file) })),
      });
    }
    return;
  }
  if (command === 'check') {
    const bundle = checkBundle();
    console.log(
      `offline build gate passed: ${bundle.assets.length} assets${bundle.archives?.length ? `, ${bundle.archives.length} archive(s)` : ''}`,
    );
    plan(true, true);
    console.log('deploy preflight and configured bindings verified');
    return;
  }
  if (command === 'archive') {
    if (!fs.existsSync(bundleFile)) throw new Error('run release:build before release');
    const bundle = JSON.parse(fs.readFileSync(bundleFile, 'utf8')) as BundleFile;
    bundle.archives = archiveRecords();
    record(bundleFile, bundle);
    console.log(JSON.stringify({ archives: bundle.archives }, null, 2));
    return;
  }
  if (command === 'isolation') {
    const other = option('--other');
    if (!other) throw new Error('--other checkout required only for cross-version audit');
    const a = inventory(root);
    const b = inventory(path.resolve(other));
    for (const kind of ['names', 'ids', 'r2', 'kv'] as const) {
      const overlap = a[kind].filter((x) => b[kind].includes(x));
      if (overlap.length) throw new Error(`${kind} collision: ${overlap.join(', ')}`);
    }
    console.log('release resource inventories disjoint');
    return;
  }
  if (command === 'verify') {
    const origins = Object.fromEntries(
      targets
        .map((c) => [c.id, componentOrigin(root, g, c.id)] as const)
        .filter(([, origin]) => origin),
    );
    const plan = planVerifyProbes(targets, origins, g.naming.profile);
    const failedProbeIds: string[] = [];
    const failures: string[] = [];
    let externalOk = 0;
    for (const probe of plan.probes) {
      try {
        const response = await fetch(probe.url, { signal: AbortSignal.timeout(15000) });
        if (!response.ok) throw new Error(`${probe.id} health ${response.status}`);
        console.log(`${probe.id} verified ${response.status} -> ${probe.url}`);
        externalOk++;
      } catch (err) {
        failedProbeIds.push(probe.id);
        failures.push(`${probe.id}: ${(err as Error).message}`);
      }
    }
    for (const id of plan.internal) {
      console.log(`${id} UNVERIFIED (no public origin; binding-only, not externally probeable)`);
    }
    console.log(
      `verify summary: external ok=${externalOk}/${plan.probes.length}; internal unverified=${plan.internal.length} [${plan.internal.join(', ')}]`,
    );
    if (verifyIsBlocked(plan, failedProbeIds)) {
      console.error('verify blocked:');
      for (const failure of failures) console.error(`- ${failure}`);
      for (const id of plan.internal) console.error(`- ${id}: UNVERIFIED (no public origin)`);
      process.exitCode = 1;
    }
    return;
  }
  if (command === 'publish') {
    const bundle = checkBundle();
    for (const dependency of order(g, selected))
      renderConfig(root, g, dependency, resources, { strict: true, compiled: false });
    const configs = plan(true, true); // Verify every target before the first remote command.
    const afterTarget: PublishAfterTargetHook = (target, results) => {
      // Demo-only checkpoint: the API Worker must be live before the public seed
      // initializes the demo workspace. `--if-empty` keeps publish non-destructive:
      // an existing demo dataset is never replaced by a release.
      const action = decideDemoSeed(g.naming.profile, target.id, args);
      if (action === 'none') return;
      if (action === 'skip') {
        results.push({ id: 'demo-seed', status: 'skipped' });
        return;
      }
      const seedArgs = ['corepack', 'pnpm', 'seed:demo:online', '--if-empty'];
      if (action === 'identity') seedArgs.push('--skip-telemetry');
      if (action === 'identity-telemetry-preview') seedArgs.push('--preview');
      run(root, seedArgs);
      results.push({ id: 'demo-seed', status: 'published' });
    };
    publishTargets(
      root,
      configs.map((target) => ({
        ...target,
        kind: targets.find((c) => c.id === target.id)?.kind ?? '',
        config: path.join(root, target.config),
      })),
      (argv) => wrangler(root, argv),
      (results) =>
        record(path.join(root, 'release/records/latest.publish.json'), {
          version: bundle.version,
          results,
          dataRollback: false,
          telemetryMode: args.includes('--telemetry-preview')
            ? 'preview'
            : args.includes('--telemetry')
              ? 'full'
              : 'identity-only',
        }),
      (target) => {
        if (target.kind === 'pages')
          fs.copyFileSync(target.config, path.join(path.dirname(target.config), 'wrangler.toml'));
      },
      afterTarget,
    );
    return;
  }
  if (command === 'resources') {
    // Resource preparation is deliberately separate; never invoked by publish.
    const actions = (g.resources ?? [])
      .map((r) => {
        const name = profileName(g, r.baseName);
        const argv =
          r.kind === 'd1'
            ? ['d1', 'create', name]
            : r.kind === 'r2'
              ? ['r2', 'bucket', 'create', name]
              : r.kind === 'queue'
                ? ['queues', 'create', name]
                : r.kind === 'kv'
                  ? ['kv', 'namespace', 'create', name]
                  : null;
        return { name, argv };
      })
      .filter((x): x is { name: string; argv: string[] } => x.argv !== null);
    const catalog = profileName(g, 'provon-telemetry');
    actions.push({
      name: catalog + ':catalog',
      argv: ['basin', 'catalog', 'enable', catalog],
    });
    actions.push({
      name: profileName(g, 'provon-app'),
      argv: [
        'pages',
        'project',
        'create',
        profileName(g, 'provon-app'),
        '--production-branch',
        'main',
      ],
    });
    if (!args.includes('--apply')) {
      console.log(
        JSON.stringify(
          {
            actions,
            note: 'Use --apply only for explicitly selected missing resources. Record generated IDs in resources.local.json.',
          },
          null,
          2,
        ),
      );
      return;
    }
    const names = option('--names')?.split(',');
    if (!names?.length) throw new Error('--names of confirmed missing resources required');
    for (const name of names)
      if (!actions.some((a) => a.name === name)) throw new Error(`unknown resource ${name}`);
    for (const action of actions.filter((a) => names.includes(a.name))) wrangler(root, action.argv);
    return;
  }
  if (command === 'db-init') {
    const api = g.components.find((c) => c.id === 'api');
    if (!api) throw new Error('api component missing from release graph');
    const config = renderConfig(root, g, api, resources);
    for (const issue of config.errors.filter((e) => /D1|migrations/.test(e)))
      throw new Error(issue);
    for (const db of config.data.d1_databases ?? [])
      wrangler(root, [
        'd1',
        'migrations',
        'apply',
        db.binding,
        '--config',
        config.file,
        args.includes('--remote') ? '--remote' : '--local',
      ]);
    return;
  }
  if (command === 'demo-seed') {
    if (g.naming.profile !== 'demo')
      throw new Error('demo-seed is available only under the demo release profile');
    const seedArgs = ['corepack', 'pnpm', 'seed:demo:online'];
    if (args.includes('--if-empty')) seedArgs.push('--if-empty');
    if (args.includes('--skip-telemetry')) seedArgs.push('--skip-telemetry');
    else if (args.includes('--telemetry-preview')) seedArgs.push('--preview');
    run(root, seedArgs);
    return;
  }
  if (command === 'secrets') {
    const file = option('--file');
    if (!file || selected.length !== 1)
      throw new Error('--only one worker and --file secret JSON required');
    const source = fs.readFileSync(path.resolve(root, file), 'utf8');
    const values = JSON.parse(source) as Record<string, string>;
    if (
      g.naming.profile === 'demo' &&
      Object.keys(values).some((key) => /^STRIPE_|^PROVON_PROVIDER_/.test(key))
    )
      throw new Error('commercial credentials forbidden in Demo');
    const target = targets[0];
    if (!target) throw new Error('no target selected for secrets');
    const cfg = renderConfig(root, g, target, resources);
    wrangler(root, ['secret', 'bulk', '--config', cfg.file], { input: source });
    return;
  }
  throw new Error(
    'expected plan|build|dry-run|check|archive|publish|verify|resources|db-init|demo-seed|secrets|isolation',
  );
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
