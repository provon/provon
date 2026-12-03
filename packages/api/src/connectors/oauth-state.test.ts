import { afterEach, describe, expect, it, vi } from 'vitest';
import { encryptSecret } from '@provon/auth/crypto/secret-sealing';
import { encodeConnectorState, decodeConnectorState } from './oauth-state.js';
afterEach(() => vi.restoreAllMocks());
describe('connector OAuth state', () => {
  it('binds the state to its user, project and connector kind', async () => {
    const state = await encodeConnectorState('key', 'user-1', 'project-1', 'github');
    await expect(decodeConnectorState('key', 'user-1', 'github', state)).resolves.toBe('project-1');
    await expect(decodeConnectorState('key', 'user-2', 'github', state)).resolves.toBeNull();
    await expect(decodeConnectorState('key', 'user-1', 'jira', state)).resolves.toBeNull();
    await expect(decodeConnectorState('other', 'user-1', 'github', state)).resolves.toBeNull();
  });
  it('rejects expiry at the exact TTL boundary and malformed ciphertext', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const state = await encodeConnectorState('key', 'user-1', 'project-1', 'github');
    clock.mockReturnValue(600999);
    await expect(decodeConnectorState('key', 'user-1', 'github', state)).resolves.toBe('project-1');
    clock.mockReturnValue(601000);
    await expect(decodeConnectorState('key', 'user-1', 'github', state)).resolves.toBeNull();
    for (const value of ['', 'invalid', `${state}.extra`]) {
      await expect(decodeConnectorState('key', 'user-1', 'github', value)).resolves.toBeNull();
    }
  });
  it('rejects authenticated payloads with invalid shape or scope fields', async () => {
    for (const payload of [
      null,
      [],
      {},
      {
        schemaVersion: 1,
        userId: 'user-1',
        kind: 'github',
        projectId: '',
        expiresAt: Date.now() + 1000,
      },
    ]) {
      const state = await encryptSecret({
        keyMaterial: 'key',
        namespace: 'connector-oauth-state',
        scope: JSON.stringify(['user-1', 'github']),
        secret: JSON.stringify(payload),
      });
      await expect(decodeConnectorState('key', 'user-1', 'github', state)).resolves.toBeNull();
    }
  });
});
