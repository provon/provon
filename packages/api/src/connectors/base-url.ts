export function normalizedBaseUrl(value: string, allowPrivate = false): string {
  const url = new URL(value || 'https://gitlab.com');
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw new Error('Integration base URL must be an HTTPS origin without credentials');
  }
  if (!allowPrivate && isPrivateHost(url.hostname)) {
    throw new Error('Integration base URL must use a public hostname');
  }
  return url.origin;
}

function isPrivateHost(value: string): boolean {
  const hostname = value
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'internal' ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata' ||
    hostname.endsWith('.metadata') ||
    hostname === '::' ||
    hostname === '::1'
  ) {
    return true;
  }
  if (hostname.includes(':')) {
    const mappedIpv4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(hostname);
    if (mappedIpv4) return isPrivateHost(mappedIpv4[1]!);
    const firstText = hostname.split(':').find((part) => part) ?? '0';
    const first = Number.parseInt(firstText, 16);
    return (
      !Number.isFinite(first) ||
      (first & 0xfe00) === 0xfc00 ||
      (first & 0xffc0) === 0xfe80 ||
      (first & 0xff00) === 0xff00
    );
  }
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168) ||
    a! >= 224
  );
}
