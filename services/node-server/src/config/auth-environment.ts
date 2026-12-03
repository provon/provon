import { isIP } from 'node:net';

const LOCALHOST_BINDING_NAMES = new Set(['localhost']);
const IPV4_LOOPBACK_FIRST_OCTET = 127;
const IPV6_LOOPBACK = '::1';

export interface NodeServerAuthEnvironmentOptions {
  readonly host: string;
}

export function createNodeServerAuthEnvironment(
  env: Record<string, string | undefined>,
  opts: NodeServerAuthEnvironmentOptions,
): Record<string, string | undefined> {
  const next = { ...env };
  if (!hasExplicitAuthTrustHost(next) && isLoopbackBindingHost(opts.host)) {
    next.PROVON_AUTH_TRUST_HOST = 'true';
  }
  return next;
}

function hasExplicitAuthTrustHost(env: Record<string, string | undefined>): boolean {
  return env.PROVON_AUTH_TRUST_HOST !== undefined || env.AUTH_TRUST_HOST !== undefined;
}

export function isLoopbackBindingHost(host: string): boolean {
  const normalized = normalizeBindingHost(host);
  if (LOCALHOST_BINDING_NAMES.has(normalized)) return true;

  const family = isIP(normalized);
  if (family === 4) return isIpv4Loopback(normalized);
  if (family === 6) return normalized === IPV6_LOOPBACK;
  return false;
}

function normalizeBindingHost(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1');
}

function isIpv4Loopback(host: string): boolean {
  return Number(host.split('.')[0]) === IPV4_LOOPBACK_FIRST_OCTET;
}
