/**
 * Routing of telemetry warehouse requests onto container shards.
 *
 * Each organization namespace maps to exactly one container instance, so
 * concurrent appends for one organization coalesce inside a single executor
 * rather than racing for Iceberg table commits.
 *
 * Both the shard count and the routing version are part of the persisted
 * routing contract: changing either moves namespaces onto different instances,
 * so a change to one is a routing migration that requires draining the previous
 * epoch before activation.
 */
const TELEMETRY_WAREHOUSE_ROUTING_VERSION = 'v1';
export const TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT = 64;

/** Iceberg namespaces and table names accept only unquoted SQL identifiers. */
const ICEBERG_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/;

export function isValidIcebergIdentifier(value: string): boolean {
  return ICEBERG_IDENTIFIER.test(value);
}

/**
 * Extracts the namespace from a `namespace.table` Iceberg identifier.
 *
 * Retention deletes name their target table rather than an organization, so the
 * namespace has to be recovered from the identifier to route the mutation to the
 * same shard that owns that organization's appends.
 */
export function namespaceFromTableIdentifier(table: string): string | undefined {
  const trimmed = table.trim();
  const separator = trimmed.indexOf('.');
  if (separator <= 0) return undefined;
  const namespace = trimmed.slice(0, separator);
  const name = trimmed.slice(separator + 1);
  if (!isValidIcebergIdentifier(namespace) || !isValidIcebergIdentifier(name)) return undefined;
  return namespace;
}

export function telemetryWarehouseShardName(namespace: string): string {
  const shard = stableNamespaceHash(namespace) % TELEMETRY_WAREHOUSE_EXECUTOR_SHARD_COUNT;
  return `warehouse-${TELEMETRY_WAREHOUSE_ROUTING_VERSION}-${String(shard).padStart(2, '0')}`;
}

/**
 * FNV-1a over the namespace's UTF-8 bytes.
 *
 * Deliberately not a cryptographic digest: shard assignment must be stable
 * across Worker versions and cheap enough to run on every request, and FNV-1a is
 * synchronous where Web Crypto is not.
 */
function stableNamespaceHash(namespace: string): number {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(namespace)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
