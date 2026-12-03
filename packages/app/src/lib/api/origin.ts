export function apiUrl(path: string): string {
  if (!isBrowser() || !path.startsWith('/')) return path;
  const origin = configuredBrowserApiOrigin();
  return origin ? new URL(path, origin).toString() : path;
}

export function apiRequestInit(init: RequestInit = {}): RequestInit {
  if (!isBrowser()) return init;
  return {
    ...init,
    credentials: 'include',
  };
}

export function apiFetch(
  fetchImpl: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const target = typeof input === 'string' ? apiUrl(input) : input;
  return fetchImpl(target, apiRequestInit(init));
}

export function configuredBrowserApiOrigin(): string {
  if (typeof __PROVON_API_ORIGIN__ !== 'string') return '';
  return __PROVON_API_ORIGIN__.trim().replace(/\/+$/, '');
}

function isBrowser(): boolean {
  return typeof window !== 'undefined';
}
