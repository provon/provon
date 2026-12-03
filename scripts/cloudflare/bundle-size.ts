import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pnpmInvocation } from '../tooling/pnpm.js';
import { repositoryRoot } from '../tooling/repository.js';
import { workerValidationTargets, type WorkerValidationTarget } from './lib/validation-targets.js';

const repoRoot = repositoryRoot;
const outRoot = resolve(repoRoot, '.wrangler/size-check');
const pnpm = pnpmInvocation(repoRoot);
const topGroupCount = positiveIntegerEnv('WORKER_SIZE_TOP_GROUPS', 6);
const topFileCount = positiveIntegerEnv('WORKER_SIZE_TOP_FILES', 8);
const attributionEnabled = process.env.WORKER_SIZE_ATTRIBUTION !== '0';

interface ContributorRow {
  bytes: number;
  displayPath: string;
  group: string;
}

const targets: Array<WorkerValidationTarget & { config: string }> = workerValidationTargets.map(
  (target) => ({
    ...target,
    config: target.exampleConfig,
  }),
);

rmSync(outRoot, { recursive: true, force: true });
mkdirSync(outRoot, { recursive: true });

let failed = false;
for (const target of targets) {
  const outdir = resolve(outRoot, target.name);
  const args = [
    'exec',
    'wrangler',
    'deploy',
    '--dry-run',
    '--outdir',
    outdir,
    '--metafile',
    resolve(outdir, 'metafile.json'),
    '--config',
    target.config,
  ];
  const result = spawnSync(pnpm.command, [...pnpm.argsPrefix, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
  });

  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error) {
    process.stderr.write(output);
    process.stderr.write(
      `\nWorker size check failed to start for ${target.name}: ${result.error.message}\n`,
    );
    failed = true;
    continue;
  }
  if (result.status !== 0) {
    process.stderr.write(output);
    process.stderr.write(`\nWorker size check failed for ${target.name}.\n`);
    failed = true;
    continue;
  }

  const match = output.match(/Total Upload:\s+([\d.]+)\s+KiB\s+\/\s+gzip:\s+([\d.]+)\s+KiB/);
  if (!match) {
    process.stderr.write(output);
    process.stderr.write(`\nCould not parse Wrangler upload size for ${target.name}.\n`);
    failed = true;
    continue;
  }

  const rawKiB = Number(match[1]!);
  const gzipKiB = Number(match[2]!);
  const status = gzipKiB <= target.gzipKiB ? 'ok' : 'over budget';
  console.log(
    `${target.name}: ${rawKiB.toFixed(2)} KiB / gzip ${gzipKiB.toFixed(2)} KiB ` +
      `(budget gzip ${target.gzipKiB} KiB) [${status}]`,
  );
  if (attributionEnabled) printBundleAttribution(target.name, outdir);
  const forbiddenInputs = findForbiddenBundleInputs(target, outdir);
  if (forbiddenInputs.length > 0) {
    failed = true;
    console.error(`Worker ${target.name} contains forbidden bundle inputs:`);
    for (const input of forbiddenInputs) console.error(`  - ${input}`);
  }

  if (gzipKiB > target.gzipKiB) {
    failed = true;
    console.error(
      `Worker ${target.name} from ${basename(target.config)} exceeds gzip budget: ` +
        `${gzipKiB.toFixed(2)} KiB > ${target.gzipKiB} KiB.`,
    );
  }
}

if (failed) process.exit(1);

function findForbiddenBundleInputs(target: WorkerValidationTarget, outdir: string): string[] {
  const forbiddenInputs = target.forbiddenInputs ?? [];
  const forbiddenPatterns = (target.forbiddenInputPatterns ?? []).map(globPattern);
  if (forbiddenInputs.length === 0 && forbiddenPatterns.length === 0) return [];
  const metafilePath = resolve(outdir, 'metafile.json');
  const metafile = JSON.parse(readFileSync(metafilePath, 'utf8')) as {
    inputs?: Record<string, unknown>;
  };
  return Object.keys(metafile.inputs ?? {})
    .map(normalizeSourcePath)
    .filter(
      (input) =>
        forbiddenInputs.some((forbidden) => input.endsWith(forbidden)) ||
        forbiddenPatterns.some((pattern) => pattern.test(input)),
    )
    .sort();
}

function globPattern(pattern: string): RegExp {
  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/]*');
  return new RegExp(`${source}$`);
}

function printBundleAttribution(targetName: string, outdir: string): void {
  const rows = readSourcemapContributors(outdir);
  if (rows.length === 0) {
    console.log('  attribution: unavailable (Wrangler sourcemap has no sourcesContent)');
    return;
  }

  const groupRows = topGroups(rows, topGroupCount);
  const fileRows = rows.slice(0, topFileCount);
  console.log(
    `  attribution (${targetName}, sourcemap source bytes, approximate): ` +
      groupRows.map((row) => `${formatKiB(row.bytes)} ${row.name}`).join(', '),
  );
  for (const row of fileRows) {
    console.log(`    ${formatKiB(row.bytes).padStart(8)}  ${row.displayPath}`);
  }
}

function readSourcemapContributors(outdir: string): ContributorRow[] {
  const mapFiles = readdirSync(outdir)
    .filter((entry) => entry.endsWith('.js.map'))
    .map((entry) => resolve(outdir, entry));
  const bySource = new Map<string, ContributorRow>();

  for (const mapFile of mapFiles) {
    const map = JSON.parse(readFileSync(mapFile, 'utf8'));
    const sources = Array.isArray(map.sources) ? map.sources : [];
    const sourcesContent = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
    for (let index = 0; index < sources.length; index += 1) {
      const source = sources[index];
      const content = sourcesContent[index];
      if (typeof source !== 'string' || typeof content !== 'string') continue;
      const bytes = Buffer.byteLength(content, 'utf8');
      if (bytes <= 0) continue;
      const key = normalizeSourcePath(source);
      const existing = bySource.get(key);
      if (!existing || existing.bytes < bytes) {
        bySource.set(key, {
          bytes,
          displayPath: displaySourcePath(key),
          group: contributorGroup(key),
        });
      }
    }
  }

  return Array.from(bySource.values()).sort((a, b) => b.bytes - a.bytes);
}

function topGroups(
  rows: readonly ContributorRow[],
  limit: number,
): Array<{ name: string; bytes: number }> {
  const groups = new Map<string, number>();
  for (const row of rows) {
    groups.set(row.group, (groups.get(row.group) ?? 0) + row.bytes);
  }
  return Array.from(groups.entries())
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, limit);
}

function normalizeSourcePath(source: string): string {
  return source
    .replace(/\\/g, '/')
    .replace(/^webpack:\/\//, '')
    .replace(/^(\.\.\/)+/, '');
}

function displaySourcePath(source: string): string {
  const nodeModulePath = nodeModuleDisplayPath(source);
  if (nodeModulePath) return nodeModulePath;
  const workspacePath = workspaceDisplayPath(source);
  return workspacePath ?? source;
}

function contributorGroup(source: string): string {
  const workspace = workspaceDisplayPath(source);
  if (workspace) return workspace.split('/').slice(0, 2).join('/');
  const nodeModulePackage = nodeModulePackageName(source);
  if (nodeModulePackage) return `node_modules/${nodeModulePackage}`;
  const first = source.split('/')[0];
  return first || source;
}

function workspaceDisplayPath(source: string): string | undefined {
  const match = /(?:^|\/)((?:packages|services|cli)\/.+)$/.exec(source);
  return match?.[1];
}

function nodeModuleDisplayPath(source: string): string | undefined {
  const pnpmPackage = pnpmPackageInfo(source);
  if (pnpmPackage) {
    return `node_modules/${pnpmPackage.name}${
      pnpmPackage.remainder ? `/${pnpmPackage.remainder}` : ''
    }`;
  }
  const packageName = nodeModulePackageName(source);
  if (!packageName) return undefined;
  const marker = `/node_modules/${packageName}/`;
  const markerIndex = source.lastIndexOf(marker);
  if (markerIndex === -1) return `node_modules/${packageName}`;
  return `node_modules/${packageName}/${source.slice(markerIndex + marker.length)}`;
}

function nodeModulePackageName(source: string): string | undefined {
  const pnpmPackage = pnpmPackageInfo(source);
  if (pnpmPackage) return pnpmPackage.name;
  const match = /(?:^|\/)node_modules\/((?:@[^/]+\/[^/]+)|[^/]+)/.exec(source);
  if (!match) return undefined;
  const parts = match[1]!.split('/');
  if (parts[0]?.startsWith('@')) {
    return parts[0] && parts[1] ? `${parts[0]}/${parts[1]}` : undefined;
  }
  return parts[0] || undefined;
}

function pnpmPackageInfo(source: string): { name: string; remainder: string } | undefined {
  const marker = 'node_modules/.pnpm/';
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) return undefined;
  const segmentStart = markerIndex + marker.length;
  const segmentEnd = source.indexOf('/', segmentStart);
  if (segmentEnd === -1) return undefined;
  const name = decodePnpmPackageName(source.slice(segmentStart, segmentEnd));
  if (!name) return undefined;
  let remainder = source.slice(segmentEnd + 1);
  if (remainder.startsWith('node_modules/')) {
    remainder = remainder.slice('node_modules/'.length);
  }
  if (remainder.startsWith(`${name}/`)) {
    remainder = remainder.slice(name.length + 1);
  }
  return { name, remainder };
}

function decodePnpmPackageName(segment: string): string | undefined {
  if (segment.startsWith('@')) {
    const versionMarker = segment.indexOf('@', 1);
    if (versionMarker === -1) return undefined;
    return segment.slice(0, versionMarker).replace(/\+/g, '/');
  }
  const versionMarker = segment.indexOf('@');
  if (versionMarker <= 0) return undefined;
  return segment.slice(0, versionMarker);
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function positiveIntegerEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
