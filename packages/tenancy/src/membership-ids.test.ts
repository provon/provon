import { describe, expect, it } from 'vitest';
import { hashOrganizationMembershipId, hashProjectMembershipId } from './membership-ids.js';

/** Derived digest width: always 13 base36 characters after the four-letter prefix. */
function digest(id: string): string {
  return id.slice(4);
}

describe('Derived membership ID golden vectors (deterministic digest)', () => {
  it('organization membership digest for (org_01, user_01) is fixed', () => {
    expect(hashOrganizationMembershipId('org_01', 'user_01')).toBe('tnom1se6r5do7k9iq');
  });

  it('project membership digest for (pro_01, user_01) is fixed', () => {
    expect(hashProjectMembershipId('pro_01', 'user_01')).toBe('tnpm2h7e2dbp1n6ih');
  });

  it('repeated calls on the same input are stable (reproducible seeds)', () => {
    expect(hashOrganizationMembershipId('org_01', 'user_01')).toBe(
      hashOrganizationMembershipId('org_01', 'user_01'),
    );
    expect(hashProjectMembershipId('pro_01', 'user_01')).toBe(
      hashProjectMembershipId('pro_01', 'user_01'),
    );
  });
});

describe('Derivation scope order (parts must not be swapped)', () => {
  it('swapping organization and user ids changes the digest', () => {
    expect(hashOrganizationMembershipId('org_01', 'user_01')).toBe('tnom1se6r5do7k9iq');
    expect(hashOrganizationMembershipId('user_01', 'org_01')).toBe('tnom25xbe72zkm0ss');
    expect(hashOrganizationMembershipId('org_01', 'user_01')).not.toBe(
      hashOrganizationMembershipId('user_01', 'org_01'),
    );
  });

  it('project and organization memberships do not collide even with the same parent/user pair', () => {
    const orgId = 'org_shared';
    const projectId = 'pro_shared';
    const userId = 'user_shared';
    expect(hashOrganizationMembershipId(orgId, userId)).not.toBe(
      hashProjectMembershipId(projectId, userId),
    );
  });
});

describe('Derivation boundaries (JSON encoding keeps part boundaries)', () => {
  it('a U+00FF character inside a part does not blur part boundaries', () => {
    expect(hashOrganizationMembershipId('aÿ', 'b')).not.toBe(
      hashOrganizationMembershipId('a', 'ÿb'),
    );
  });

  it('different text groupings produce different digests', () => {
    expect(hashOrganizationMembershipId('ab', '')).not.toBe(hashOrganizationMembershipId('a', 'b'));
  });

  it('non-ASCII parts are encoded and reversed order changes the digest', () => {
    expect(hashOrganizationMembershipId('测试', 'u')).toBe(
      hashOrganizationMembershipId('测试', 'u'),
    );
    expect(hashOrganizationMembershipId('测试', 'u')).not.toBe(
      hashOrganizationMembershipId('试测', 'u'),
    );
  });

  it('distinct astral characters stay distinguishable', () => {
    expect(hashProjectMembershipId('😀', 'u')).not.toBe(hashProjectMembershipId('😂', 'u'));
    expect(hashProjectMembershipId('\u{1F600}', 'u')).toBe(
      hashProjectMembershipId('\u{1F600}', 'u'),
    );
  });

  it('reproduces fixed vectors for kana, Hangul, Arabic and accented-Latin parent/user pairs', () => {
    expect(hashOrganizationMembershipId('org-日本語', 'user-サブ')).toBe('tnom1365hhqx0pcpe');
    expect(hashProjectMembershipId('pro-한국어', 'user-사용자')).toBe('tnpm04fjdelhygq9r');
    expect(hashOrganizationMembershipId('org-مرحبا', 'user-عربي')).toBe('tnom0f3qd75r8vrw4');
    expect(hashProjectMembershipId('cafétéria-ñ', 'user-naïve')).toBe('tnpm1242bwmd68yto');
    expect(hashOrganizationMembershipId('안녕', 'u')).toBe('tnom1cr84tpyzsc59');
    expect(hashOrganizationMembershipId('녕안', 'u')).toBe('tnom0m61wtvu7b3qf');
    expect(hashOrganizationMembershipId('안녕', 'u')).not.toBe(
      hashOrganizationMembershipId('녕안', 'u'),
    );
  });

  it('short digests are always zero-padded to the fixed 13-character width', () => {
    for (let index = 0; index < 500; index += 1) {
      expect(digest(hashOrganizationMembershipId(`org-${index}`, 'user'))).toHaveLength(13);
      expect(digest(hashProjectMembershipId(`pro-${index}`, 'user'))).toHaveLength(13);
    }
  });

  it('a large realistic combination space produces no collisions', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 20000; index += 1) {
      ids.add(hashOrganizationMembershipId(`org-${index % 97}`, `user-${index}`));
    }
    expect(ids.size).toBe(20000);
  });
});
