/**
 * Base URL a decision-server health probe should target.
 *
 * The endpoint the user typed wins. When the optional override is empty, a
 * placeholder that is itself an absolute http(s) URL is used, which is how the
 * provider catalog exposes its default endpoint. Anything else (for example
 * "Custom endpoint") cannot be probed without an explicit URL and returns null.
 */
export function resolveHealthProbeBaseUrl(entered: string, placeholder: string): string | null {
  const value = entered.trim();
  if (value) return value;
  const fallback = placeholder.trim();
  return /^https?:\/\//.test(fallback) ? fallback : null;
}

/**
 * Resolve the health-probe base for the custom-provider create form.
 *
 * In base-url mode the field is the server origin/base path and `/health` is
 * appended directly. In exact-url mode the field is the full decision endpoint
 * (for example `http://host:8018/v1/systemone`); the server-level health
 * document is served from that URL's origin, so only the origin is used.
 * Empty or non-http(s) input returns null so the caller can ask for a URL.
 */
export function resolveCustomHealthProbeBaseUrl(
  mode: 'base-url' | 'exact-url',
  entered: string,
): string | null {
  const value = entered.trim();
  if (!value) return null;
  if (mode === 'base-url') {
    return /^https?:\/\//.test(value) ? value.replace(/\/+$/, '') : null;
  }
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.origin;
  } catch {
    return null;
  }
}
