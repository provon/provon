import { describe, expect, it } from 'vitest';
import { encryptGatewaySettingsSecret, decryptGatewaySettingsSecret } from './secrets.js';
describe('encryptGatewaySettingsSecret', () => {
  it('round trips while isolating organization and key scope', async () => {
    const input = { authSecret: 'root-key', organizationId: 'org-1' };
    const encryptedSecret = await encryptGatewaySettingsSecret({ ...input, secret: 'token' });
    await expect(decryptGatewaySettingsSecret({ ...input, encryptedSecret })).resolves.toBe(
      'token',
    );
    await expect(
      decryptGatewaySettingsSecret({ ...input, organizationId: 'org-2', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptGatewaySettingsSecret({ ...input, authSecret: 'other-key', encryptedSecret }),
    ).rejects.toThrow();
  });
});
