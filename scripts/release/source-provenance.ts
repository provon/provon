/**
 * Concrete source-provenance helpers for the release producer.
 *
 * These functions record what a pinned build consumed: a git revision/dirty
 * flag and a relative-path content hash. They never store machine absolute
 * paths. `release:publish` does not import this module; only producer commands
 * (`release:build`, `container:record`) call it.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const EXCLUDED = new Set([
  'target',
  'node_modules',
  '.git',
  'dist',
  'build',
  'release',
  '.generated',
  'coverage',
  '.stage',
  '.svelte-kit',
  '.wrangler',
  '.cache',
  '.vite',
  '.rustc_info.json',
]);
// Build outputs that must never feed the source fingerprint. Checked-in source
// under src/**/generated (e.g. protobuf decoders) remains tracked.
const EXCLUDED_EXTENSIONS = new Set(['.tsbuildinfo', '.map']);

export interface GitRevision {
  revision: string | null;
  dirty: boolean | null;
}

export function gitRevision(dir: string): GitRevision {
  const rev = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' });
  if (rev.status !== 0) return { revision: null, dirty: null };
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' });
  return {
    revision: rev.stdout.trim(),
    dirty: status.status === 0 ? status.stdout.trim().length > 0 : null,
  };
}

export interface HashEntry {
  rel: string;
  file: string;
}

export interface HashTreeResult {
  contentHash: string;
  files: number;
}

/** Deterministic sha256 over sorted relative paths + file bytes under relPaths. */
export function hashTree(
  rootDir: string,
  relPaths: string[],
  extraFiles: HashEntry[] = [],
): HashTreeResult {
  const hash = crypto.createHash('sha256');
  const collected: HashEntry[] = [];
  const walk = (abs: string, rel: string): void => {
    if (!fs.existsSync(abs)) return;
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      if (EXCLUDED.has(entry.name)) continue;
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      const nextAbs = path.join(abs, entry.name);
      if (entry.isDirectory()) walk(nextAbs, nextRel);
      else if (!EXCLUDED_EXTENSIONS.has(path.extname(entry.name))) {
        collected.push({ rel: nextRel.split(path.sep).join('/'), file: nextAbs });
      }
    }
  };
  for (const rel of relPaths) {
    const abs = path.join(rootDir, rel);
    if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isDirectory()) walk(abs, rel);
    else collected.push({ rel: rel.split(path.sep).join('/'), file: abs });
  }
  for (const extra of extraFiles) collected.push(extra);
  collected.sort((a, b) => a.rel.localeCompare(b.rel));
  for (const item of collected) {
    hash.update(item.rel);
    hash.update('\0');
    hash.update(fs.readFileSync(item.file));
    hash.update('\0');
  }
  return { contentHash: hash.digest('hex'), files: collected.length };
}

/** sha256 of a single relative lockfile; null when the file is absent. */
export function fileSha256(absPath: string): string | null {
  if (!fs.existsSync(absPath)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

export interface ToolchainInfo {
  node: string;
  packageManager: string | null;
  python: string | null;
}

/** Toolchain coordinates recorded alongside source content; no versions are mutated. */
export function buildToolchain(repoRoot: string): ToolchainInfo {
  let packageManager: string | null = null;
  try {
    packageManager =
      (
        JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as {
          packageManager?: string;
        }
      ).packageManager ?? null;
  } catch {
    packageManager = null;
  }
  // Optional: the non-Windows archive backend invokes python3; record its version
  // when present, but never fail a provenance snapshot when the runner lacks it.
  let python: string | null = null;
  const pythonProbe = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  if (pythonProbe.status === 0) {
    const match = pythonProbe.stdout.trim().match(/Python\s+(\S+)/);
    if (match) python = match[1] ?? null;
  }
  return { node: process.versions.node, packageManager, python };
}

export interface SourceProvenance {
  kind: string;
  repo: string;
  revision: string | null;
  dirty: boolean | null;
  files: number;
  contentHash: string;
  lockfile: { file: string; sha256: string | null };
  toolchain: ToolchainInfo;
  recordedAt: string;
}

/**
 * Public application source provenance consumed by the producer build.
 * kind 'sibling-public' resolves the relative ../provon checkout; kind 'self'
 * records this repository's own source. Only repository-relative coordinates
 * are emitted.
 */
export function publicSourceProvenance(root: string, kind: string): SourceProvenance | null {
  const repoRoot = kind === 'sibling-public' ? path.resolve(root, '..', 'provon') : root;
  if (!fs.existsSync(path.join(repoRoot, 'package.json'))) return null;
  const { revision, dirty } = gitRevision(repoRoot);
  const { contentHash, files } = hashTree(repoRoot, [
    'packages',
    'services/cloudflare/src',
    'services/cloudflare/package.json',
    'services/cloudflare/tsconfig.json',
  ]);
  return {
    kind,
    repo: kind === 'sibling-public' ? '../provon' : '.',
    revision,
    dirty,
    files,
    contentHash,
    lockfile: {
      file: 'pnpm-lock.yaml',
      sha256: fileSha256(path.join(repoRoot, 'pnpm-lock.yaml')),
    },
    toolchain: buildToolchain(repoRoot),
    recordedAt: new Date().toISOString(),
  };
}
