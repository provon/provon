import { describe, expect, it } from 'vitest';
import { encryptGatewaySettingsSecret, decryptGatewaySettingsSecret } from './secrets.js';
describe('encryptGatewaySettingsSecret', () => {
  it('round trips while isolating project, key and credential scope', async () => {
    const input = { authSecret: 'root-key', projectId: 'project-1' };
    const encryptedSecret = await encryptGatewaySettingsSecret({ ...input, secret: 'token' });
    await expect(decryptGatewaySettingsSecret({ ...input, encryptedSecret })).resolves.toBe(
      'token',
    );
    await expect(
      decryptGatewaySettingsSecret({ ...input, projectId: 'project-2', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptGatewaySettingsSecret({ ...input, authSecret: 'other-key', encryptedSecret }),
    ).rejects.toThrow();
  });
});
