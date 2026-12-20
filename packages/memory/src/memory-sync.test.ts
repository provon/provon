import { describe, expect, it } from 'vitest';
import { planMemorySync } from './memory-sync.js';

const file = (
  fingerprint: string,
  extra: Partial<{
    kind: 'workflow' | 'project_convention';
    source: string | null;
    anchorFingerprint: string | null;
  }> = {},
) => ({
  fingerprint,
  kind: 'workflow' as const,
  content: fingerprint,
  ...extra,
});
const remote = (id: string, fingerprint: string) => ({
  id,
  fingerprint,
  kind: 'workflow' as const,
  content: fingerprint,
});

describe('planMemorySync', () => {
  it('pushes file-only and pulls remote-only fingerprints', () => {
    const plan = planMemorySync({
      fileEntries: [file('fp-local'), file('fp-both')],
      remoteEntries: [remote('m1', 'fp-remote'), remote('m2', 'fp-both')],
    });
    expect(plan.pushNew.map((e) => e.fingerprint)).toEqual(['fp-local']);
    expect(plan.pushUpdates).toHaveLength(0);
    expect(plan.pull.map((e) => e.fingerprint)).toEqual(['fp-remote']);
    expect(plan.matched).toEqual(['fp-both']);
  });

  it('detects deletions against the previous file set and tombstones them', () => {
    const plan = planMemorySync({
      fileEntries: [file('fp-keep')],
      remoteEntries: [remote('m1', 'fp-gone'), remote('m2', 'fp-keep')],
      previousFileFingerprints: ['fp-keep', 'fp-gone'],
    });
    expect(plan.deletions).toEqual(['fp-gone']);
    expect(plan.tombstones).toContain('fp-gone');
    expect(plan.pull.map((e) => e.fingerprint)).not.toContain('fp-gone');
  });

  it('keeps existing tombstones across runs', () => {
    const plan = planMemorySync({
      fileEntries: [],
      remoteEntries: [remote('m1', 'fp-old')],
      tombstones: ['fp-old'],
    });
    expect(plan.pull).toHaveLength(0);
    expect(plan.tombstones).toEqual(['fp-old']);
  });

  it('does not push a locally retained entry whose fingerprint is tombstoned', () => {
    const plan = planMemorySync({
      // The bullet stays in the file after a global delete, but its fp is a
      // tombstone and the remote row is gone.
      fileEntries: [file('fp-deleted', { source: 'provon:mmem_gone' })],
      remoteEntries: [],
      tombstones: ['fp-deleted'],
    });
    expect(plan.pushNew).toHaveLength(0);
    expect(plan.pushUpdates).toHaveLength(0);
    expect(plan.pull).toHaveLength(0);
  });

  it('still pushes a reworded entry whose new fingerprint is not tombstoned', () => {
    const plan = planMemorySync({
      fileEntries: [file('fp-new', { source: 'provon:mmem_gone', anchorFingerprint: 'fp-old' })],
      remoteEntries: [],
      tombstones: ['fp-old'],
    });
    expect(plan.pushNew.map((e) => e.fingerprint)).toEqual(['fp-new']);
  });

  it('deduplicates repeated fingerprints on both sides', () => {
    const plan = planMemorySync({
      fileEntries: [file('fp-a'), file('fp-a')],
      remoteEntries: [remote('m1', 'fp-a'), remote('m2', 'fp-a')],
    });
    expect(plan.pushNew).toHaveLength(0);
    expect(plan.matched).toEqual(['fp-a']);
  });

  it('does not tombstone anything on the first run without a previous snapshot', () => {
    const plan = planMemorySync({ fileEntries: [file('fp-a')], remoteEntries: [] });
    expect(plan.deletions).toEqual([]);
    expect(plan.tombstones).toEqual([]);
  });

  it('server edit wins when the anchored file block is untouched (P0 scenario)', () => {
    // File still holds the old wording fpA; anchor records fpA; server row m1
    // was edited to fpB. The stale file block must NOT be pushed as new/update.
    const plan = planMemorySync({
      fileEntries: [file('fpA', { source: 'provon:m1', anchorFingerprint: 'fpA' })],
      remoteEntries: [remote('m1', 'fpB')],
    });
    expect(plan.pushNew).toHaveLength(0);
    expect(plan.pushUpdates).toHaveLength(0);
    expect(plan.pull.map((e) => e.fingerprint)).toEqual(['fpB']);
  });

  it('file edit wins and updates the anchored row (P1 scenario)', () => {
    // User edited the bullet: current fpN differs from anchor fpA.
    const plan = planMemorySync({
      fileEntries: [file('fpN', { source: 'provon:m1', anchorFingerprint: 'fpA' })],
      remoteEntries: [remote('m1', 'fpA')],
    });
    expect(plan.pushNew).toHaveLength(0);
    expect(plan.pushUpdates).toEqual([
      { memoryId: 'm1', entry: expect.objectContaining({ fingerprint: 'fpN' }) },
    ]);
    expect(plan.pull).toHaveLength(0);
  });

  it('flags a both-sided divergence as a conflict while letting the file win', () => {
    const plan = planMemorySync({
      fileEntries: [file('fpN', { source: 'provon:m1', anchorFingerprint: 'fpA' })],
      remoteEntries: [remote('m1', 'fpB')],
    });
    expect(plan.pushUpdates).toHaveLength(1);
    expect(plan.conflicts).toContain('m1');
  });

  it('defers to the server for an anchored block that carries no fingerprint', () => {
    const plan = planMemorySync({
      fileEntries: [file('fpA', { source: 'provon:m1', anchorFingerprint: null })],
      remoteEntries: [remote('m1', 'fpB')],
    });
    expect(plan.pushUpdates).toHaveLength(0);
    expect(plan.pull.map((e) => e.fingerprint)).toEqual(['fpB']);
  });
});
