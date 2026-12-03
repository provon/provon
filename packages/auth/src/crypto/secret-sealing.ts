import { base64UrlToBytes, bytesToBase64Url, requiredCrypto, toBuffer } from './material.js';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface ScopedSecretInput {
  keyMaterial: string;
  namespace: string;
  scope: string;
}

export async function encryptSecret(
  input: ScopedSecretInput & { secret: string },
): Promise<string> {
  const iv = new Uint8Array(12);
  requiredCrypto().getRandomValues(iv);
  const key = await deriveAesKey(input.keyMaterial, input.namespace);
  const ciphertext = await requiredCrypto().subtle.encrypt(
    { name: 'AES-GCM', iv: toBuffer(iv), additionalData: aad(input.namespace, input.scope) },
    key,
    toBuffer(textEncoder.encode(input.secret)),
  );
  return `v1.${bytesToBase64Url(iv)}.${bytesToBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(
  input: ScopedSecretInput & { encryptedSecret: string },
): Promise<string> {
  const parts = input.encryptedSecret.split('.');
  const [version, ivEncoded, ciphertextEncoded] = parts;
  if (parts.length !== 3 || version !== 'v1' || !ivEncoded || !ciphertextEncoded) {
    throw new Error('Unsupported encrypted secret format');
  }
  const key = await deriveAesKey(input.keyMaterial, input.namespace);
  const plaintext = await requiredCrypto().subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toBuffer(base64UrlToBytes(ivEncoded)),
      additionalData: aad(input.namespace, input.scope),
    },
    key,
    toBuffer(base64UrlToBytes(ciphertextEncoded)),
  );
  return textDecoder.decode(plaintext);
}

async function deriveAesKey(keyMaterial: string, namespace: string): Promise<CryptoKey> {
  const digest = await requiredCrypto().subtle.digest(
    'SHA-256',
    textEncoder.encode(`provon:${namespace}:v1:${keyMaterial}`),
  );
  return requiredCrypto().subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

function aad(namespace: string, scope: string): ArrayBuffer {
  return toBuffer(textEncoder.encode(`${namespace}:${scope}`));
}
