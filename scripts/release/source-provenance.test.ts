import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { repositoryRoot } from '../tooling/repository.js';
import { hashTree, publicSourceProvenance, fileSha256 } from './source-provenance.js';
import { graph } from './configuration.js';

const root = repositoryRoot;

describe('source provenance', () => {
  it('hashTree is deterministic and drifts when a tracked source file changes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-provenance-'));
    fs.mkdirSync(path.join(dir, 'mod', 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'mod', 'src', 'a.ts'), 'v1\n');
    fs.writeFileSync(path.join(dir, 'mod', 'package.json'), '{}');
    const before = hashTree(dir, ['mod']);
    const repeat = hashTree(dir, ['mod']);
    expect(before.contentHash).toBe(repeat.contentHash);
    fs.writeFileSync(path.join(dir, 'mod', 'src', 'a.ts'), 'v2\n');
    const after = hashTree(dir, ['mod']);
    expect(after.contentHash).not.toBe(before.contentHash);
    expect(before.contentHash).toMatch(/^[0-9a-f]{64}$/);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Integration-style probe against the real checkout: it shells out to git in
  // the (possibly dirty) working tree and synchronously walks packages/** plus
  // services/cloudflare/src. Parallel-worker contention is mitigated by the
  // shared Vitest config rather than a per-test timeout ceiling.
  it('application provenance emits relative coordinates only, never machine absolute paths', () => {
    const g = graph(root);
    const kind = g.naming.profile === 'saas' ? 'sibling-public' : 'self';
    const provenance = publicSourceProvenance(root, kind);
    expect(provenance).not.toBeNull();
    if (!provenance) return;
    expect(provenance.repo).toBe(kind === 'sibling-public' ? '../provon' : '.');
    expect(provenance.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(provenance.files).toBeGreaterThan(0);
    expect(typeof provenance.dirty).toBe('boolean');
    expect(provenance.lockfile.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(provenance.lockfile.file).toBe('pnpm-lock.yaml');
    expect(typeof provenance.toolchain.node).toBe('string');
    expect(provenance.toolchain.node.length).toBeGreaterThan(0);
    expect(provenance.toolchain.packageManager).toBeTruthy();
    expect(JSON.stringify(provenance)).not.toContain('/Users/');
  });

  it('lockfile digest changes when lockfile bytes change and null when absent', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-lockfile-'));
    const lockfile = path.join(dir, 'pnpm-lock.yaml');
    fs.writeFileSync(lockfile, 'lockfileVersion: "9.0"\n');
    const before = fileSha256(lockfile);
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    fs.writeFileSync(lockfile, 'lockfileVersion: "9.0"\nimporters:\n');
    expect(fileSha256(lockfile)).not.toBe(before);
    expect(fileSha256(path.join(dir, 'missing.yaml'))).toBeNull();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('container Dockerfile COPY inputs exist under the recorded relative context', () => {
    const g = graph(root);
    const container = g.components.find((c) => c.kind === 'container')!;
    const base = path.resolve(root, container.source!.contextDir);
    for (const rel of [
      'Dockerfile.telemetry-warehouse',
      'containers/telemetry-warehouse-executor/Cargo.toml',
      'containers/telemetry-warehouse-executor/Cargo.lock',
      'containers/telemetry-warehouse-executor/src',
    ]) {
      expect(fs.existsSync(path.join(base, rel))).toBe(true);
    }
  });

  it('container crate tests are tracked so the hash is not a COPY-only subset', () => {
    const g = graph(root);
    const container = g.components.find((c) => c.kind === 'container')!;
    const base = path.resolve(root, container.source!.contextDir);
    expect(
      fs.existsSync(path.join(base, 'containers/telemetry-warehouse-executor/tests/http.rs')),
    ).toBe(true);
  });
});
