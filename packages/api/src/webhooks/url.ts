/**
 * Webhook endpoint URL validation. Webhooks make the server issue requests to
 * a caller-supplied destination, so credentials in the URL are rejected and
 * private/loopback destinations are blocked unless the deployment explicitly
 * allows private integration URLs (self-hosted/dev).
 */

/**
 * Resolves a hostname to its IP addresses. The runtime entrypoint injects the
 * platform resolver (Node `node:dns/promises`); the API package itself stays
 * free of Node-only imports.
 */
export type WebhookHostnameResolver = (hostname: string) => Promise<readonly string[]>;

export interface WebhookUrlPolicy {
  allowPrivate?: boolean;
  /**
   * Permit plain HTTP to PUBLIC hosts. Defaults to false so public endpoints
   * stay https-only even on self-hosted Node. The explicit
   * `PROVON_WEBHOOK_ALLOW_PRIVATE_URLS=true` escape hatch enables this too.
   */
  allowPublicHttp?: boolean;
  /**
   * DNS resolution port used to validate non-literal hostnames. When absent
   * (e.g. the Cloudflare Worker, whose edge cannot route to RFC1918 ranges)
   * only the literal classification runs.
   */
  resolveHostname?: WebhookHostnameResolver;
}

/**
 * Resolve the endpoint policy for a deployment. An explicit
 * `PROVON_WEBHOOK_ALLOW_PRIVATE_URLS` value always wins: `true` is the full
 * guarded-environment escape hatch (private hosts AND plain HTTP), `false` is
 * strict public-https. When unset, self-hosted Node keeps allowing private
 * integration targets (plain HTTP to those hosts is fine), but public hosts
 * still require https; every other target stays fully strict.
 */
export function resolveWebhookUrlPolicy(input: {
  allowPrivateSetting: string | undefined;
  deploymentTarget: string;
  resolveHostname?: WebhookHostnameResolver;
}): WebhookUrlPolicy {
  const resolver = input.resolveHostname ? { resolveHostname: input.resolveHostname } : {};
  if (input.allowPrivateSetting === undefined) {
    return input.deploymentTarget === 'node-server'
      ? { allowPrivate: true, allowPublicHttp: false, ...resolver }
      : { allowPrivate: false, allowPublicHttp: false, ...resolver };
  }
  const permissive = input.allowPrivateSetting === 'true';
  return { allowPrivate: permissive, allowPublicHttp: permissive, ...resolver };
}

export class WebhookUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookUrlError';
  }
}

export function parseWebhookUrl(value: string, policy: WebhookUrlPolicy = {}): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new WebhookUrlError('Webhook URL must be a valid http(s) URL.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new WebhookUrlError('Webhook URL must use http or https.');
  }
  if (url.username || url.password) {
    throw new WebhookUrlError('Webhook URL must not include credentials.');
  }
  if (url.protocol === 'http:' && !isPrivateHost(url.hostname) && !policy.allowPublicHttp) {
    throw new WebhookUrlError('Public webhook URLs must use https.');
  }
  if (!policy.allowPrivate && isPrivateHost(url.hostname)) {
    throw new WebhookUrlError('Webhook URL must point to a public host.');
  }
  return url;
}

/**
 * Admission + per-attempt destination guard. The synchronous parser covers
 * scheme, credentials and IP-literal classification; for a non-literal
 * hostname under the strict policy the injected resolver must answer with
 * only public addresses, closing the DNS-rebinding gap where a public name
 * resolves to loopback/link-local/private space. Lookup failures and empty
 * answers fail closed, matching the Gateway/MCP outbound URL policy.
 */
export async function assertWebhookDestinationAllowed(
  value: string,
  policy: WebhookUrlPolicy = {},
): Promise<URL> {
  const url = parseWebhookUrl(value, policy);
  if (policy.allowPrivate || !policy.resolveHostname) return url;

  const hostname = normalizeHost(url.hostname);
  if (isIpLiteral(hostname)) return url;

  let addresses: readonly string[];
  try {
    addresses = await policy.resolveHostname(hostname);
  } catch {
    throw new WebhookUrlError('Webhook host could not be resolved.');
  }
  if (addresses.length === 0) {
    throw new WebhookUrlError('Webhook host did not resolve to an address.');
  }
  for (const address of addresses) {
    if (isPrivateHost(address)) {
      throw new WebhookUrlError('Webhook URL must resolve to a public host.');
    }
  }
  return url;
}

function normalizeHost(value: string): string {
  return value
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function isIpLiteral(hostname: string): boolean {
  if (parseIpv4Octets(hostname) !== null) return true;
  return hostname.includes(':') && parseIpv6Words(hostname) !== null;
}

export function isPrivateHost(value: string): boolean {
  const hostname = value
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'internal' ||
    hostname.endsWith('.internal') ||
    hostname === 'local' ||
    hostname.endsWith('.local') ||
    hostname === 'metadata' ||
    hostname.endsWith('.metadata') ||
    hostname === 'metadata.google.internal'
  ) {
    return true;
  }
  if (hostname.includes(':')) return isPrivateIpv6(hostname);
  const octets = parseIpv4Octets(hostname);
  return octets ? isPrivateIpv4(...octets) : false;
}

function parseIpv4Octets(value: string): [number, number, number, number] | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => {
    if (!/^\d+$/.test(part)) return null;
    const parsed = Number(part);
    return parsed >= 0 && parsed <= 255 ? parsed : null;
  });
  return octets.every((part): part is number => part !== null)
    ? ([octets[0]!, octets[1]!, octets[2]!, octets[3]!] as const)
    : null;
}

function isPrivateIpv4(a: number, b: number, c: number, _d: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Parse an IPv6 literal into eight 16-bit words; null when malformed. */
function parseIpv6Words(value: string): number[] | null {
  const lower = value.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(lower) || lower.split('::').length > 2) return null;

  let normalized = lower;
  const dottedTail = /(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dottedTail) {
    const ipv4 = parseIpv4Octets(dottedTail[1]!);
    if (!ipv4) return null;
    const [a, b, c, d] = ipv4;
    normalized = `${lower.slice(0, -dottedTail[1]!.length)}${((a << 8) | b).toString(16)}:${(
      (c << 8) |
      d
    ).toString(16)}`;
  }

  const [leftText, rightText] = normalized.split('::');
  const left = leftText ? leftText.split(':') : [];
  const right = rightText !== undefined ? rightText.split(':') : [];
  if (rightText === undefined && left.length !== 8) return null;
  if (rightText !== undefined && left.length + right.length >= 8) return null;

  const missing = rightText === undefined ? 0 : 8 - left.length - right.length;
  const parts = [...left, ...Array.from({ length: missing }, () => '0'), ...right];
  if (parts.length !== 8 || parts.some((part) => !/^[0-9a-f]{1,4}$/.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

function isPrivateIpv6(value: string): boolean {
  const words = parseIpv6Words(value);
  // An unparseable colon-bearing literal fails closed.
  if (!words) return true;

  const isUnspecified = words.every((word) => word === 0);
  const isLoopback = words.slice(0, 7).every((word) => word === 0) && words[7] === 1;
  if (isUnspecified || isLoopback) return true;

  const first = words[0]!;
  if (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xff00) === 0xff00 || // ff00::/8 multicast
    (first === 0x2001 && words[1] === 0x0db8) // 2001:db8::/32 documentation
  ) {
    return true;
  }

  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d, e.g.
  // ::127.0.0.1 normalized to ::7f00:1) both embed an IPv4 address.
  const mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  const compatible = !mapped && words.slice(0, 6).every((word) => word === 0);
  if (mapped || compatible) {
    return isPrivateIpv4(words[6]! >> 8, words[6]! & 0xff, words[7]! >> 8, words[7]! & 0xff);
  }
  return false;
}
