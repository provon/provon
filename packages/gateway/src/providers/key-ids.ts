/**
 * Provider-domain identity: generated ids for provider key rows, credential
 * rows, and model-binding rows, plus the derived credential runtime
 * fingerprint.
 *
 * The generated ids use hyphen-free UUIDv7 hex bodies. The credential
 * fingerprint is derived only from the credential id, letting the routing
 * layer identify a credential stably without exposing plaintext secrets. The
 * generated row and the derived fingerprint share the same four-letter
 * prefix and are told apart by their body shape.
 */
import { fnv1a64BigInt } from 'fnv1a-64';
import { v7, type Version7Options } from 'uuid';

/** Provider key row prefix (`gw` domain + `ky` entity). */
const PROVIDER_KEY_ID_PREFIX = 'gwky';
/** Provider credential row prefix, shared by the generated id and the derived fingerprint (`gw` + `cr`). */
const PROVIDER_CREDENTIAL_ID_PREFIX = 'gwcr';
/** Provider model-binding row prefix (`gw` domain + `mb` entity). */
const PROVIDER_MODEL_BINDING_ID_PREFIX = 'gwmb';

/** Mint a provider key row id; tests pass uuid options for a deterministic body. */
export function createGatewayProviderKeyId(options?: Version7Options): string {
  return `${PROVIDER_KEY_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Mint a provider credential row id; tests pass uuid options for a deterministic body. */
export function createGatewayProviderCredentialId(options?: Version7Options): string {
  return `${PROVIDER_CREDENTIAL_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Mint a provider model-binding row id; tests pass uuid options for a deterministic body. */
export function createGatewayModelBindingId(options?: Version7Options): string {
  return `${PROVIDER_MODEL_BINDING_ID_PREFIX}${v7(options).replace(/-/g, '')}`;
}

/** Derive the routing-layer credential fingerprint; the only input scope is the credential id. */
export function hashGatewayCredentialFingerprint(credentialId: string): string {
  return `${PROVIDER_CREDENTIAL_ID_PREFIX}${digest([credentialId])}`;
}

/** JSON-encode the part list and render a fixed-width 13-character base36 digest. */
function digest(parts: readonly string[]): string {
  return fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
}
