const encoder = new TextEncoder();

/** D1 rows are capped at 2 MB; leave room for sibling columns and encoding overhead. */
export const MAX_METADATA_JSON_BYTES = 1_000_000;

export function assertJsonByteSize(value: unknown, field: string): void {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw new Error(`${field} must be JSON-serializable`, { cause: error });
  }
  const size = encoder.encode(serialized).byteLength;
  if (size > MAX_METADATA_JSON_BYTES) {
    throw new Error(
      `${field} is ${size} bytes; maximum allowed size is ${MAX_METADATA_JSON_BYTES} bytes`,
    );
  }
}
