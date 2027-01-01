import { encryptSecret, decryptSecret } from '@provon/auth/crypto/secret-sealing';

interface CredentialScope {
  authSecret: string;
  organizationId: string;
  credentialId: string;
}

export function encryptGatewayCredential(
  input: CredentialScope & { secret: string },
): Promise<string> {
  return encryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'gateway-provider-credentials',
    scope: JSON.stringify([input.organizationId, input.credentialId]),
    secret: input.secret,
  });
}

export function decryptGatewayCredential(
  input: CredentialScope & { encryptedSecret: string },
): Promise<string> {
  return decryptSecret({
    keyMaterial: input.authSecret,
    namespace: 'gateway-provider-credentials',
    scope: JSON.stringify([input.organizationId, input.credentialId]),
    encryptedSecret: input.encryptedSecret,
  });
}

const MASK_PREFIX_LENGTH = 14;
const MASK_SUFFIX_LENGTH = 4;

/**
 * Display-safe form of a provider credential secret: `prefix...suffix`, the same convention the
 * project API key list uses. Secrets too short for the visible parts to leave anything hidden are
 * masked entirely.
 */
export function maskGatewayCredentialSecret(secret: string): string {
  const value = secret.trim();
  if (value.length <= MASK_SUFFIX_LENGTH * 2) return '••••••••';
  const prefixLength = Math.min(MASK_PREFIX_LENGTH, value.length - MASK_SUFFIX_LENGTH);
  return `${value.slice(0, prefixLength)}...${value.slice(-MASK_SUFFIX_LENGTH)}`;
}
