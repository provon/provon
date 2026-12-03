import { describe, expect, it } from 'vitest';
import {
  hashConversationEvidenceRevisionId,
  hashConversationEvidenceSnapshotId,
} from './evidence-snapshot.js';

describe('Snapshot identity golden vectors', () => {
  it('real call-site deterministic vectors stay byte-for-byte stable', () => {
    expect(hashConversationEvidenceSnapshotId('proj-1', 'conv-1', 'rev-1')).toBe(
      'obes3qnbqxdj38aeh',
    );
    expect(hashConversationEvidenceRevisionId('conv-1', 42)).toBe('ober0vfaf12kv7czv');
  });

  it('non-ASCII parts hash distinctly; different orderings produce different ids', () => {
    expect(hashConversationEvidenceRevisionId('测试', 7)).toBe('ober0ywoff4yzjfhc');
    expect(hashConversationEvidenceSnapshotId('proj-1', '测试', 'rev-1')).toBe('obes0bkvp6olqawod');

    expect(hashConversationEvidenceRevisionId('测试', 7)).not.toBe(
      hashConversationEvidenceRevisionId('试测', 7),
    );
    expect(hashConversationEvidenceSnapshotId('proj-1', 'café', 'r')).not.toBe(
      hashConversationEvidenceSnapshotId('proj-1', 'cafe', 'r'),
    );
  });

  it('reproduces fixed vectors for kana, Hangul, Arabic and accented-Latin parts', () => {
    expect(hashConversationEvidenceRevisionId('日本語', 7)).toBe('ober0d3e3ehodd111');
    expect(hashConversationEvidenceSnapshotId('proj-1', 'セッション', 'rev-1')).toBe(
      'obes1e4lhdub204m6',
    );
    expect(hashConversationEvidenceRevisionId('한국어', 7)).toBe('ober0i73414oero71');
    expect(hashConversationEvidenceSnapshotId('proj-1', 'مرجع-محادثة', 'rev-1')).toBe(
      'obes1a06m0zph57h7',
    );
    expect(hashConversationEvidenceSnapshotId('proj-1', 'naïve-ñ', 'r')).toBe('obes06eovrovvk3o7');
  });

  it('digest suffix stays fixed at 13 base36 chars, including for empty parts', () => {
    const cases = [
      hashConversationEvidenceSnapshotId('p', 'c', 'r'),
      hashConversationEvidenceSnapshotId('p', '', 'r'),
      hashConversationEvidenceSnapshotId('p', 'café', 'r'),
      hashConversationEvidenceSnapshotId('p', 'セッション', 'r'),
      hashConversationEvidenceSnapshotId('p', '한국어', 'r'),
      hashConversationEvidenceSnapshotId('p', 'مرجع', 'r'),
      hashConversationEvidenceRevisionId('c', 0),
      hashConversationEvidenceRevisionId('测试', 7),
      hashConversationEvidenceRevisionId('日本語', 7),
      hashConversationEvidenceRevisionId('한국어', 7),
    ];
    for (const id of cases) {
      expect(id.slice(-13)).toMatch(/^[0-9a-z]{13}$/);
    }
  });

  it('is deterministic: repeated calls on the same input yield the same id', () => {
    for (let index = 0; index < 100; index += 1) {
      expect(hashConversationEvidenceSnapshotId('proj-1', 'conv-1', 'rev-1')).toBe(
        'obes3qnbqxdj38aeh',
      );
    }
  });
});
