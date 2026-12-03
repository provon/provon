import { describe, expect, it } from 'vitest';
import {
  createOrganizationId,
  createOrganizationInvitationId,
  createOrganizationMembershipId,
  createProjectId,
  createProjectMembershipId,
} from './uuidv7-workspace-id.js';

/** Fixed test timestamp: 2023-11-14T22:13:20Z. */
const FIXED_NOW_MS = 1700000000000;

/** Fixed options with all-zero random bytes. */
function zeroOptions() {
  return { msecs: FIXED_NOW_MS, random: new Uint8Array(16) };
}

/** Under a fixed clock with zero random bits, the body is fixed by the timestamp and version/variant bits. */
const ZERO_RANDOM_BODY = '018bcfe5680070008000000000000000';

/** Body = the 32 hex characters after the id prefix. */
function body(id: string): string {
  return id.slice(4);
}

describe('Workspace random ID golden vectors (fixed clock and fixed random bytes)', () => {
  it('organization IDs keep the tnor prefix with a deterministic body', () => {
    expect(createOrganizationId(zeroOptions())).toBe(`tnor${ZERO_RANDOM_BODY}`);
  });

  it('project IDs keep the tnpj prefix with a deterministic body', () => {
    expect(createProjectId(zeroOptions())).toBe(`tnpj${ZERO_RANDOM_BODY}`);
  });

  it('organization membership IDs keep the tnom prefix', () => {
    expect(createOrganizationMembershipId(zeroOptions())).toBe(`tnom${ZERO_RANDOM_BODY}`);
  });

  it('project membership IDs keep the tnpm prefix', () => {
    expect(createProjectMembershipId(zeroOptions())).toBe(`tnpm${ZERO_RANDOM_BODY}`);
  });

  it('organization invitation IDs keep the tniv prefix', () => {
    expect(createOrganizationInvitationId(zeroOptions())).toBe(`tniv${ZERO_RANDOM_BODY}`);
  });

  it('random bytes land in their body positions while version/variant bits stay set', () => {
    const random = new Uint8Array(16);
    for (let index = 0; index < 16; index += 1) random[index] = (index * 17 + 3) & 0xff;
    expect(createOrganizationId({ msecs: FIXED_NOW_MS, random })).toBe(
      'tnor018bcfe568007697aa2e71becfe0f102',
    );
  });
});

describe('UUIDv7 body structure', () => {
  it('every business constructor emits a prefix plus 32 lowercase hex characters', () => {
    expect(createOrganizationId()).toMatch(/^tnor[0-9a-f]{32}$/);
    expect(createProjectId()).toMatch(/^tnpj[0-9a-f]{32}$/);
    expect(createOrganizationMembershipId()).toMatch(/^tnom[0-9a-f]{32}$/);
    expect(createProjectMembershipId()).toMatch(/^tnpm[0-9a-f]{32}$/);
    expect(createOrganizationInvitationId()).toMatch(/^tniv[0-9a-f]{32}$/);
  });

  it('carries RFC 9562 version 7 and variant markers', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = body(createOrganizationId());
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current time in the first 48 bits', () => {
    const before = Date.now();
    const hex = body(createOrganizationId());
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);
  });

  it('does not repeat within the same millisecond', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 50000; index += 1) ids.add(createProjectId());
    expect(ids.size).toBe(50000);
  });

  it('produces different random bits when the timestamp stays fixed', () => {
    const bodies = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      bodies.add(body(createOrganizationId()).slice(13));
    }
    expect(bodies.size).toBe(500);
  });
});
