import { encryptSecret, decryptSecret } from '@provon/auth/crypto/secret-sealing';

interface CredentialScope {
  authSecret: string;
  organizationId: string;
}

export function encryptGatewaySettingsSecret(
  input: CredentialScope & { secret: string },
): Promise<string> {
  return encryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'gateway-settings',
    scope: JSON.stringify([input.organizationId]),
    secret: input.secret,
  });
}

export function decryptGatewaySettingsSecret(
  input: CredentialScope & { encryptedSecret: string },
): Promise<string> {
  return decryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'gateway-settings',
    scope: JSON.stringify([input.organizationId]),
    encryptedSecret: input.encryptedSecret,
  });
}
