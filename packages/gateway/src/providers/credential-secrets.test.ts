import { describe, expect, it } from 'vitest';
import {
  decryptGatewayCredential,
  encryptGatewayCredential,
  maskGatewayCredentialSecret,
} from './credential-secrets.js';
describe('encryptGatewayCredential', () => {
  it('round trips while isolating organization, key and credential scope', async () => {
    const input = { authSecret: 'root-key', organizationId: 'org-1', credentialId: 'credential-1' };
    const encryptedSecret = await encryptGatewayCredential({ ...input, secret: 'token' });
    await expect(decryptGatewayCredential({ ...input, encryptedSecret })).resolves.toBe('token');
    await expect(
      decryptGatewayCredential({ ...input, organizationId: 'org-2', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptGatewayCredential({ ...input, authSecret: 'other-key', encryptedSecret }),
    ).rejects.toThrow();
    await expect(
      decryptGatewayCredential({ ...input, credentialId: 'credential-2', encryptedSecret }),
    ).rejects.toThrow();
  });
});

describe('maskGatewayCredentialSecret', () => {
  it('keeps an identifying prefix and suffix', () => {
    expect(maskGatewayCredentialSecret('sk-proj-abcdefghijklmnopwxyz')).toBe(
      'sk-proj-abcdef...wxyz',
    );
  });

  it('hides secrets too short for a partial reveal', () => {
    expect(maskGatewayCredentialSecret('short')).toBe('••••••••');
  });
});
