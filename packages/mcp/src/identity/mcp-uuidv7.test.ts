import { describe, expect, it } from 'vitest';
import { createPrefixedMcpId } from './mcp-uuidv7.js';
import { createMcpServerId } from '../servers.js';
import { createMcpToolId } from '../tools.js';
import { createMcpCredentialId } from '../credentials.js';
import { createMcpAccessPolicyId } from '../policies.js';
import { createMcpCredentialAuditId } from '../credential-audit.js';

/** Fixed test timestamp: 2023-11-14T22:13:20Z. */
const FIXED_NOW_MS = 1700000000000;
/** With all-zero random bytes the body is fixed by the timestamp and version/variant bits. */
const ZERO_RANDOM_BODY = '018bcfe5680070008000000000000000';
/** Body for a fixed deterministic byte sequence. */
const MIXED_RANDOM_BODY = '018bcfe568007697aa2e71becfe0f102';

/** Fixed options with all-zero random bytes. */
function zeroOptions() {
  return { msecs: FIXED_NOW_MS, random: new Uint8Array(16) };
}

/** Strip the prefix and return the 32-character hex body. */
function body(id: string): string {
  return id.slice(4);
}

describe('mcp UUIDv7 mechanism golden vectors (fixed time + fixed random bytes)', () => {
  it('reproduces the fixed body with zero random bytes', () => {
    expect(createPrefixedMcpId('mcsr', zeroOptions())).toBe(`mcsr${ZERO_RANDOM_BODY}`);
  });

  it('places mixed random bytes into their slots without overriding version/variant bits', () => {
    const random = new Uint8Array(16);
    for (let index = 0; index < 16; index += 1) random[index] = (index * 17 + 3) & 0xff;
    expect(createPrefixedMcpId('mcsr', { msecs: FIXED_NOW_MS, random })).toBe(
      `mcsr${MIXED_RANDOM_BODY}`,
    );
  });
});

describe('UUIDv7 body structure (production random source)', () => {
  it('emits a fixed prefix followed by 32 lowercase hex characters', () => {
    expect(body(createMcpServerId())).toMatch(/^[0-9a-f]{32}$/);
  });

  it('carries the RFC 9562 version 7 nibble and the variant bits', () => {
    for (let index = 0; index < 200; index += 1) {
      const hex = body(createMcpServerId());
      expect(hex[12]).toBe('7');
      expect(Number.parseInt(hex.slice(16, 18), 16) & 0xc0).toBe(0x80);
    }
  });

  it('encodes the current time in the leading 48 bits while the random tail varies', () => {
    const before = Date.now();
    const hex = body(createMcpServerId());
    const after = Date.now();
    const timeMs = Number.parseInt(hex.slice(0, 12), 16);
    expect(timeMs).toBeGreaterThanOrEqual(before);
    expect(timeMs).toBeLessThanOrEqual(after);

    const tails = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      tails.add(body(createMcpServerId()).slice(13));
    }
    expect(tails.size).toBe(500);
  });

  it('never repeats within the same millisecond', () => {
    const ids = new Set<string>();
    for (let index = 0; index < 50000; index += 1) ids.add(createMcpServerId());
    expect(ids.size).toBe(50000);
  });
});

describe('business factory prefixes per responsibility module', () => {
  it('server / tool / credential / policy / audit factories each carry their fixed prefix', () => {
    expect(createMcpServerId()).toMatch(/^mcsr[0-9a-f]{32}$/);
    expect(createMcpToolId()).toMatch(/^mcto[0-9a-f]{32}$/);
    expect(createMcpCredentialId()).toMatch(/^mccr[0-9a-f]{32}$/);
    expect(createMcpAccessPolicyId()).toMatch(/^mcpl[0-9a-f]{32}$/);
    expect(createMcpCredentialAuditId()).toMatch(/^mcca[0-9a-f]{32}$/);
  });

  it('keeps the five factory prefixes distinct from one another', () => {
    const factories = [
      createMcpServerId,
      createMcpToolId,
      createMcpCredentialId,
      createMcpAccessPolicyId,
      createMcpCredentialAuditId,
    ];
    const prefixes = new Set(factories.map((factory) => factory().slice(0, 4)));
    expect(prefixes.size).toBe(5);
  });
});
