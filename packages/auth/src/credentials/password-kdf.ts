import { base64UrlToBytes, bytesToBase64Url, requiredCrypto } from '../crypto/material.js';

export async function pbkdf2Sha256Base64Url(input: {
  password: string;
  salt: string;
  iterations: number;
  keyLengthBytes: number;
}): Promise<string> {
  const key = await requiredCrypto().subtle.importKey(
    'raw',
    new TextEncoder().encode(input.password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await requiredCrypto().subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: base64UrlToBytes(input.salt) as BufferSource,
      iterations: input.iterations,
    },
    key,
    input.keyLengthBytes * 8,
  );
  return bytesToBase64Url(new Uint8Array(bits));
}
