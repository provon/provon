/**
 * Webhook entity identifiers. Prefixes are registered in
 * scripts/checks/id-prefix-registry.ts under the `wh` domain.
 */

function mintPrefixed(prefix: string): string {
  const uuid = globalThis.crypto.randomUUID().replace(/-/g, '');
  return `${prefix}${uuid}`;
}

export function createWebhookEndpointId(): string {
  return mintPrefixed('whep');
}

export function createWebhookDeliveryId(): string {
  return mintPrefixed('whdl');
}

export function createWebhookEventId(): string {
  return mintPrefixed('whev');
}
