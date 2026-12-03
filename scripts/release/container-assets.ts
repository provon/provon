/**
 * Container executor producer inputs.
 *
 * Boundary rules:
 * - The fixed image pin lives only in scripts/release/container-lock.json (the
 *   `image` block). resources.local.json image metadata is never consumed.
 * - There is no committed/retained build-context tarball. The producer records a
 *   relative source provenance (dockerfile, context dir, crate files, content
 *   hash, git revision, dirty flag) so CI can rebuild from the same sibling/self
 *   checkout; machine absolute paths are never stored.
 * - The crate tree is tracked in full (including tests/). The Dockerfile COPY
 *   list (Cargo.toml, Cargo.lock, src/) is a strict subset, so the content hash
 *   can never omit a required build input.
 * - Ordinary `release:publish` never reads the sibling source checkout and never
 *   builds images. Only this producer (`container:record|build`) consumes
 *   source; the published artifact remains the pinned image reference@digest.
 *   `record` writes metadata only and never packs an asset tarball.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { graph, run, wrangler, profileName, type ReleaseGraph } from './configuration.js';
import { gitRevision, hashTree } from './source-provenance.js';

interface ContainerLockSource {
  kind: string;
  dockerfile: string;
  contextDir: string;
  dockerCopies: string[];
  files: number;
  contentHash: string;
  revision: string | null;
  dirty: boolean | null;
  recordedAt: string;
}

interface ContainerLockImage {
  reference: string | null;
  digest: string | null;
}

interface ContainerLock {
  schemaVersion: number;
  product: string;
  profile: string;
  executorName: string;
  source?: ContainerLockSource;
  image: ContainerLockImage;
}

const root = path.resolve(import.meta.dirname, '../..');
const g: ReleaseGraph = graph(root);
const container = g.components.find((c) => c.kind === 'container');
if (!container?.source)
  throw new Error('release graph declares no container component with source');
const command = process.argv[2] ?? 'status';
const lockPath = path.join(root, 'scripts/release/container-lock.json');
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as ContainerLock;

const source = container.source;
const contextDir = path.resolve(root, source.contextDir);
const dockerfile = path.resolve(root, source.dockerfile);
const sourceRoot = source.kind === 'sibling-public' ? path.resolve(root, '..', 'provon') : root;

const CRATE_DIR = 'containers/telemetry-warehouse-executor';
// Inputs actually copied by Dockerfile.telemetry-warehouse (strict subset).
const DOCKER_COPIES = [`${CRATE_DIR}/Cargo.toml`, `${CRATE_DIR}/Cargo.lock`, `${CRATE_DIR}/src`];

function provenanceHash() {
  const dockerfileRel = path.relative(contextDir, dockerfile).split(path.sep).join('/');
  return hashTree(contextDir, [CRATE_DIR], [{ rel: dockerfileRel, file: dockerfile }]);
}

const save = (): void => fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
const daemon = (): boolean => spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0;

function requireSource(): void {
  if (!fs.existsSync(dockerfile) || !fs.existsSync(contextDir)) {
    throw new Error('container source missing: relative dockerfile/context not found');
  }
  for (const rel of DOCKER_COPIES) {
    if (!fs.existsSync(path.join(contextDir, rel))) {
      throw new Error(`Dockerfile input missing under context: ${rel}`);
    }
  }
}

function check(): void {
  requireSource();
  const current = provenanceHash();
  if (lock.source?.contentHash && lock.source.contentHash !== current.contentHash) {
    throw new Error(
      'container source drifted since provenance was recorded; run release:container:record',
    );
  }
}

try {
  if (command === 'record') {
    requireSource();
    const git = gitRevision(sourceRoot);
    const current = provenanceHash();
    lock.source = {
      kind: source.kind,
      dockerfile: source.dockerfile,
      contextDir: source.contextDir,
      dockerCopies: DOCKER_COPIES,
      files: current.files,
      contentHash: current.contentHash,
      revision: git?.revision ?? null,
      dirty: git?.dirty ?? null,
      recordedAt: new Date().toISOString(),
    };
    save();
    console.log('recorded relative container source provenance (no context tarball)');
    console.log(JSON.stringify({ source: lock.source }, null, 2));
  } else if (command === 'check') {
    check();
    console.log('Container source provenance verified; this is not an image build or push.');
  } else if (command === 'status') {
    console.log(
      JSON.stringify(
        {
          kind: source.kind,
          dockerfile: source.dockerfile,
          contextDir: source.contextDir,
          recordedSource: lock.source ?? null,
          daemon: daemon(),
          image: lock.image,
        },
        null,
        2,
      ),
    );
  } else if (command === 'build') {
    // A producer rebuilds drifted inputs; only consumers validate the old pin.
    requireSource();
    if (!daemon()) throw new Error('Docker daemon unavailable: image NOT built or pushed');
    const version = (
      JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }
    ).version;
    const tag = `${profileName(g, container.baseName)}:${version}`;
    const sourceHash = provenanceHash().contentHash;
    const sourceRevision = gitRevision(sourceRoot)?.revision ?? '';
    run(root, [
      'docker',
      'build',
      '--platform',
      'linux/amd64',
      '--provenance=false',
      '--load',
      '-f',
      dockerfile,
      '-t',
      tag,
      '--label',
      `org.opencontainers.image.title=${profileName(g, container.baseName)}`,
      '--label',
      'org.opencontainers.image.scope=public-demo',
      '--label',
      'provon.container.profile=demo',
      '--label',
      `provon.container.source-hash=${sourceHash}`,
      '--label',
      `provon.container.revision=${sourceRevision}`,
      contextDir,
    ]);
    if (process.argv.includes('--push')) wrangler(root, ['containers', 'push', tag]);
    console.log(
      `Image built${process.argv.includes('--push') ? ' and pushed' : ' locally'}; pin the returned registry reference@digest with release:container:pin`,
    );
  } else if (command === 'pin') {
    const ref = process.argv[3];
    if (!ref || !/^registry\.cloudflare\.com\/[a-f0-9]+\/.+@sha256:[a-f0-9]{64}$/.test(ref)) {
      throw new Error(
        'pin requires the exact managed registry image@sha256 returned by the producer',
      );
    }
    if (!ref.split('/').at(-1)!.startsWith(profileName(g, container.baseName))) {
      throw new Error('image belongs to another product');
    }
    lock.image = { reference: ref.split('@')[0]!, digest: ref.split('@')[1]! };
    save();
  } else {
    throw new Error('expected record|check|status|build [--push]|pin IMAGE@DIGEST');
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
}
