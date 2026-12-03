import { describe, expect, it } from 'vitest';
import { encryptMcpCredential, decryptMcpCredential } from './credential-secrets.js';
describe('encryptMcpCredential', () => {
  it('round trips while isolating project, key and credential scope', async () => {
    const input = { authSecret: 'root-key', projectId: 'project-1', credentialId: 'credential-1' };
    const encryptedSecret = await encryptMcpCredential({ ...input, secret: 'token' });
    await expect(decryptMcpCredential({ ...input, encryptedSecret })).resolves.toBe('token');
    await expect(
      decryptMcpCredential({ ...input, projectId: 'project-2', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptMcpCredential({ ...input, authSecret: 'other-key', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptMcpCredential({ ...input, credentialId: 'credential-2', encryptedSecret }),
    ).rejects.toThrow();
  });
});
