import type { McpServerRecord } from './servers.js';

export interface McpOutboundUrlPolicy {
  readonly resolveHostname?: (
    hostname: string,
  ) => Promise<readonly (string | { address: string })[]>;
  /** Test-only escape hatch for loopback fixtures. Private and link-local ranges remain blocked. */
  readonly allowLoopback?: boolean;
}

/** The configured public hostname could not be resolved before an outbound MCP request. */
export class McpUpstreamHostnameResolutionError extends Error {
  constructor(cause?: unknown) {
    super('Could not resolve the upstream hostname. Check the server URL and DNS configuration.', {
      cause,
    });
    this.name = 'McpUpstreamHostnameResolutionError';
  }
}

export function parseMcpOutboundUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('MCP upstream URL is invalid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('MCP upstream URLs must use http or https');
  }
  if (url.username || url.password) {
    throw new Error('MCP upstream URLs must not include credentials');
  }
  return url;
}

export async function assertAllowedMcpOutboundUrl(
  value: string,
  policy: McpOutboundUrlPolicy = {},
): Promise<void> {
  const url = parseMcpOutboundUrl(value);
  const hostname = normalizeHostname(url.hostname);
  assertPublicHostName(hostname, policy.allowLoopback ?? false);

  const literal = ipAddressStatus(hostname, policy.allowLoopback ?? false);
  if (literal === 'blocked') throw new Error('MCP upstream host must use a public IP address');
  if (literal === 'public') return;
  if (!policy.resolveHostname) return;

  let resolved: readonly (string | { address: string })[];
  try {
    resolved = await policy.resolveHostname(hostname);
  } catch (error) {
    throw new McpUpstreamHostnameResolutionError(error);
  }
  if (resolved.length === 0) throw new McpUpstreamHostnameResolutionError();
  for (const entry of resolved) {
    const address = typeof entry === 'string' ? entry : entry.address;
    if (ipAddressStatus(normalizeHostname(address), policy.allowLoopback ?? false) !== 'public') {
      throw new Error('MCP upstream hostname must resolve only to public IP addresses');
    }
  }
}

export async function assertAllowedMcpServer(
  server: Pick<McpServerRecord, 'baseUrl'>,
  policy: McpOutboundUrlPolicy = {},
): Promise<void> {
  if (!server.baseUrl) throw new Error('MCP HTTP server requires a base URL');
  await assertAllowedMcpOutboundUrl(server.baseUrl, policy);
}

function assertPublicHostName(hostname: string, allowLoopback: boolean): void {
  const loopback = hostname === 'localhost' || hostname.endsWith('.localhost');
  if (loopback && allowLoopback) return;
  if (
    loopback ||
    hostname === 'internal' ||
    hostname.endsWith('.internal') ||
    hostname === 'local' ||
    hostname.endsWith('.local') ||
    hostname === 'metadata' ||
    hostname.endsWith('.metadata') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error('MCP upstream host must be a public hostname');
  }
}

type IpAddressStatus = 'public' | 'blocked' | 'not_ip';

function ipAddressStatus(value: string, allowLoopback: boolean): IpAddressStatus {
  const ipv4 = parseIpv4(value);
  if (ipv4) return isBlockedIpv4(ipv4, allowLoopback) ? 'blocked' : 'public';
  if (value.includes(':')) return isBlockedIpv6(value, allowLoopback) ? 'blocked' : 'public';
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

function isBlockedIpv4(
  [a, b, c]: [number, number, number, number],
  allowLoopback: boolean,
): boolean {
  if (allowLoopback && a === 127) return false;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isBlockedIpv6(value: string, allowLoopback: boolean): boolean {
  const words = parseIpv6(value);
  if (!words) return true;

  const isUnspecified = words.every((word) => word === 0);
  const isLoopback = words.slice(0, 7).every((word) => word === 0) && words[7] === 1;
  if (isLoopback && allowLoopback) return false;
  if (isUnspecified || isLoopback) return true;

  const first = words[0]!;
  if (
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80 ||
    (first & 0xff00) === 0xff00 ||
    (first === 0x2001 && words[1] === 0x0db8)
  ) {
    return true;
  }

  const mappedIpv4 =
    words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff
      ? wordsToIpv4(words[6]!, words[7]!)
      : null;
  if (mappedIpv4) return isBlockedIpv4(mappedIpv4, allowLoopback);

  const compatibleIpv4 = words.slice(0, 6).every((word) => word === 0)
    ? wordsToIpv4(words[6]!, words[7]!)
    : null;
  if (compatibleIpv4) return isBlockedIpv4(compatibleIpv4, allowLoopback);

  return false;
}

function parseIpv6(value: string): readonly number[] | null {
  const lower = value.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(lower) || lower.split('::').length > 2) return null;

  let normalized = lower;
  const dottedTail = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dottedTail) {
    const ipv4 = parseIpv4(dottedTail[1]!);
    if (!ipv4) return null;
    normalized = `${lower.slice(0, -dottedTail[1]!.length)}${((ipv4[0] << 8) | ipv4[1]).toString(16)}:${((ipv4[2] << 8) | ipv4[3]).toString(16)}`;
  }

  const [leftText, rightText] = normalized.split('::');
  const left = leftText ? leftText.split(':') : [];
  const right = rightText ? rightText.split(':') : [];
  if (rightText === undefined && left.length !== 8) return null;
  if (rightText !== undefined && left.length + right.length >= 8) return null;

  const missing = rightText === undefined ? 0 : 8 - left.length - right.length;
  const parts = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function wordsToIpv4(high: number, low: number): [number, number, number, number] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}
