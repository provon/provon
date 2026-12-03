import { describe, expect, it } from 'vitest';
import { encryptConnectorSecret, decryptConnectorSecret } from './secrets.js';
describe('encryptConnectorSecret', () => {
  it('round trips while isolating project, key and credential scope', async () => {
    const input = { authSecret: 'root-key', projectId: 'project-1', kind: 'github' };
    const encryptedSecret = await encryptConnectorSecret({ ...input, secret: 'token' });
    await expect(decryptConnectorSecret({ ...input, encryptedSecret })).resolves.toBe('token');
    await expect(
      decryptConnectorSecret({ ...input, projectId: 'project-2', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptConnectorSecret({ ...input, authSecret: 'other-key', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptConnectorSecret({ ...input, kind: 'jira', encryptedSecret }),
    ).rejects.toThrow();
  });
});
