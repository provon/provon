import {
  defaultGatewayProviderManifestRegistry,
  type GatewayProviderManifestRegistry,
} from './manifest-registry.js';
import type { GatewayAttempt } from '../attempt/types.js';
import type { GatewayProviderEndpointConfig } from './types.js';
import { assertValidEndpointBridges, endpointConfigUrls } from './endpoint-config.js';

export interface GatewayHostnameResolution {
  address: string;
}

export type GatewayHostnameResolver = (
  hostname: string,
) => Promise<readonly (string | GatewayHostnameResolution)[]>;

export interface GatewayBaseUrlPolicy {
  resolveHostname?: GatewayHostnameResolver;
  providerRegistry?: GatewayProviderManifestRegistry;
}

export function normalizeGatewayProviderBaseUrl(
  provider: string,
  value: unknown,
  registry: GatewayProviderManifestRegistry = defaultGatewayProviderManifestRegistry,
): string | undefined {
  const normalizedProvider = registry.normalize(String(provider ?? ''));
  const definition = registry.manifest(normalizedProvider);
  if (!definition) throw new Error(`Unknown gateway provider: ${normalizedProvider}`);

  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    if (definition.requiresBaseUrl) {
      throw new Error(`${definition.displayName} requires a base URL`);
    }
    return undefined;
  }

  const url = parseGatewayBaseUrl(text);
  assertProviderBaseUrlShape(normalizedProvider, url, registry);
  return url.toString().replace(/\/$/, '');
}

export async function assertAllowedGatewayProviderBaseUrl(
  provider: string,
  baseUrl: string,
  policy: GatewayBaseUrlPolicy = {},
): Promise<void> {
  const registry = policy.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  const normalizedProvider = registry.normalize(provider);
  const url = parseGatewayBaseUrl(baseUrl);
  assertProviderBaseUrlShape(normalizedProvider, url, registry);

  const definition = registry.manifest(normalizedProvider);
  if (definition?.customBaseUrl) {
    await assertPublicGatewayHost(url.hostname, policy);
  }
}

export async function assertAllowedGatewayOutboundUrl(
  attempt: GatewayAttempt,
  url: string,
  policy: GatewayBaseUrlPolicy = {},
): Promise<void> {
  const registry = policy.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  const definition = registry.manifest(attempt.upstream.driverId ?? attempt.provider);
  if (!definition?.customBaseUrl) return;

  const parsed = parseGatewayUrl(url);
  assertHttpUrl(parsed, 'Gateway upstream URLs');
  assertNoUrlCredentials(parsed, 'Gateway upstream URLs');
  await assertPublicGatewayHost(parsed.hostname, policy);
}

export async function assertAllowedGatewayEndpointConfig(
  driverId: string,
  config: GatewayProviderEndpointConfig,
  policy: GatewayBaseUrlPolicy = {},
): Promise<void> {
  const registry = policy.providerRegistry ?? defaultGatewayProviderManifestRegistry;
  const definition = registry.manifest(driverId);
  if (!definition) throw new Error(`Unknown gateway provider driver: ${driverId}`);
  assertValidEndpointBridges(config);
  if (
    Object.keys(config.endpointBridges ?? {}).length > 0 &&
    definition.provider !== 'openai-compatible'
  ) {
    throw new Error('Endpoint bridges are only supported by the OpenAI-compatible driver');
  }

  const urls = endpointConfigUrls(config);
  if (urls.length === 0) throw new Error('At least one Gateway endpoint URL is required');
  for (const value of urls) {
    const url = parseGatewayUrl(value);
    assertHttpUrl(url, 'Gateway endpoint URLs');
    assertNoUrlCredentials(url, 'Gateway endpoint URLs');
    if (url.hash) throw new Error('Gateway endpoint URLs must not include fragments');
    if (config.mode === 'base-url' && url.search) {
      throw new Error('Gateway provider base URLs must not include query parameters');
    }
    if (definition.customBaseUrl) await assertPublicGatewayHost(url.hostname, policy);
  }
}

function assertProviderBaseUrlShape(
  provider: string,
  url: URL,
  registry: GatewayProviderManifestRegistry,
): void {
  assertHttpUrl(url, 'Gateway provider base URLs');
  assertNoUrlCredentials(url, 'Gateway provider base URLs');
  if (url.search || url.hash) {
    throw new Error('Gateway provider base URLs must not include query or fragment');
  }

  const definition = registry.manifest(provider);
  if (!definition) throw new Error(`Unknown gateway provider: ${provider}`);
  if (definition.customBaseUrl) return;
  // Providers that require an operator-configured base URL have no fixed
  // official origin to compare against.
  if (definition.requiresBaseUrl || !definition.defaultBaseUrl) return;

  const defaultUrl = new URL(definition.defaultBaseUrl);
  if (!sameUrlOrigin(url, defaultUrl)) {
    throw new Error(
      `${definition.displayName} uses a fixed official endpoint. Use OpenAI-compatible for custom upstream hosts.`,
    );
  }
}

function parseGatewayBaseUrl(value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new Error(`Invalid gateway provider base URL: ${value}`);
  }
}

function parseGatewayUrl(value: string): URL {
  try {
    return new URL(value);
  } catch {
    throw new Error(`Invalid gateway upstream URL: ${value}`);
  }
}

function assertHttpUrl(url: URL, subject: string): void {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${subject} must use http or https`);
  }
}

function assertNoUrlCredentials(url: URL, subject: string): void {
  if (url.username || url.password) {
    throw new Error(`${subject} must not include credentials`);
  }
}

function sameUrlOrigin(a: URL, b: URL): boolean {
  return (
    a.protocol === b.protocol &&
    normalizeHostname(a.hostname) === normalizeHostname(b.hostname) &&
    a.port === b.port
  );
}

async function assertPublicGatewayHost(
  hostname: string,
  policy: GatewayBaseUrlPolicy,
): Promise<void> {
  const normalized = normalizeHostname(hostname);
  assertPublicHostName(normalized);

  const literal = publicIpAddressStatus(normalized);
  if (literal === 'blocked') {
    throw new Error('Gateway provider base URL host must resolve to a public IP address');
  }
  if (literal === 'public') return;

  if (!policy.resolveHostname) return;

  const resolved = await policy.resolveHostname(normalized);
  if (resolved.length === 0) {
    throw new Error(`Gateway provider base URL host did not resolve: ${normalized}`);
  }

  for (const entry of resolved) {
    const address = typeof entry === 'string' ? entry : entry.address;
    if (publicIpAddressStatus(normalizeHostname(address)) !== 'public') {
      throw new Error('Gateway provider base URL host must resolve only to public IP addresses');
    }
  }
}

function assertPublicHostName(hostname: string): void {
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'internal' ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata' ||
    hostname.endsWith('.metadata')
  ) {
    throw new Error('Gateway provider base URL host must be a public hostname');
  }
}

type IpAddressStatus = 'public' | 'blocked' | 'not_ip';

function publicIpAddressStatus(value: string): IpAddressStatus {
  const ipv4 = parseIpv4(value);
  if (ipv4) return isBlockedIpv4(ipv4) ? 'blocked' : 'public';
  if (looksLikeIpv6(value)) return isBlockedIpv6(value) ? 'blocked' : 'public';
  return 'not_ip';
}

function normalizeHostname(value: string): string {
  return value
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function parseIpv4(value: string): [number, number, number, number] | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const numbers = parts.map((part) => {
    if (!/^\d+$/.test(part)) return null;
    const parsed = Number(part);
    return parsed >= 0 && parsed <= 255 ? parsed : null;
  });
  return numbers.every((part): part is number => part !== null)
    ? ([numbers[0], numbers[1], numbers[2], numbers[3]] as [number, number, number, number])
    : null;
}

function isBlockedIpv4([a, b, c, d]: [number, number, number, number]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 ||
    (a === 169 && b === 254 && c === 169 && d === 254)
  );
}

function looksLikeIpv6(value: string): boolean {
  return value.includes(':');
}

function isBlockedIpv6(value: string): boolean {
  const lower = value.toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (mapped) {
    const ipv4 = parseIpv4(mapped[1]!);
    return ipv4 ? isBlockedIpv4(ipv4) : true;
  }

  if (
    lower === '::' ||
    lower === '::1' ||
    lower === '0:0:0:0:0:0:0:0' ||
    lower === '0:0:0:0:0:0:0:1'
  ) {
    return true;
  }

  const first = firstIpv6Hextet(lower);
  if (first === null) return true;
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00;
}

function firstIpv6Hextet(value: string): number | null {
  const firstText = value.split(':').find((part) => part.length > 0) ?? '0';
  if (!/^[0-9a-f]{1,4}$/i.test(firstText)) return null;
  return Number.parseInt(firstText, 16);
}
