/**
 * Narrows body bytes to the `BodyInit` an upstream `fetch` call accepts without
 * copying when the bytes already own a whole `ArrayBuffer`.
 */
export function arrayBufferForBody(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
