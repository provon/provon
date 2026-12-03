import { encryptSecret, decryptSecret } from '@provon/auth/crypto/secret-sealing';

interface CredentialScope {
  authSecret: string;
  projectId: string;
  kind: string;
}

export function encryptConnectorSecret(
  input: CredentialScope & { secret: string },
): Promise<string> {
  return encryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'project-connectors',
    scope: JSON.stringify([input.projectId, input.kind]),
    secret: input.secret,
  });
}

export function decryptConnectorSecret(
  input: CredentialScope & { encryptedSecret: string },
): Promise<string> {
  return decryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'project-connectors',
    scope: JSON.stringify([input.projectId, input.kind]),
    encryptedSecret: input.encryptedSecret,
  });
}
