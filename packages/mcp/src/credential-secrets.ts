import { encryptSecret, decryptSecret } from '@provon/auth/crypto/secret-sealing';

interface CredentialScope {
  authSecret: string;
  projectId: string;
  credentialId: string;
}

export function encryptMcpCredential(input: CredentialScope & { secret: string }): Promise<string> {
  return encryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'mcp-server-credentials',
    scope: JSON.stringify([input.projectId, input.credentialId]),
    secret: input.secret,
  });
}

export function decryptMcpCredential(
  input: CredentialScope & { encryptedSecret: string },
): Promise<string> {
  return decryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'mcp-server-credentials',
    scope: JSON.stringify([input.projectId, input.credentialId]),
    encryptedSecret: input.encryptedSecret,
  });
}
