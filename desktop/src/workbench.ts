/**
 * Project reference shown by the Workbench page: project routes carry it in
 * the path, while the guided onboarding flow carries it as `?project=`.
 */
export function projectOnPage(url: string, origin: string): string | null {
  let page: URL;
  try {
    page = new URL(url);
  } catch {
    return null;
  }
  if (page.origin !== origin) return null;
  const direct = /^\/(?:settings\/)?projects\/([^/]+)(?:\/|$)/.exec(page.pathname)?.[1];
  if (direct) return decodePathSegment(direct);
  if (page.pathname === '/onboarding') {
    const ref = page.searchParams.get('project')?.trim();
    return ref ? ref : null;
  }
  return null;
}

function decodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Returns a safe same-origin Workbench path (pathname + query + hash) for
 * post-sign-in navigation, rejecting external URLs and protocol-relative
 * paths so a renderer cannot turn the callback into an open redirect.
 */
export function internalWorkbenchPath(value: unknown, workbench: string): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return null;
  try {
    const target = new URL(trimmed, workbench);
    if (target.origin !== workbench) return null;
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return null;
  }
}

/**
 * Only the hosted Workbench stays inside the app window (including its email
 * sign-in page). Every other HTTPS destination (OAuth providers, docs,
 * connector authorization) opens in the user's default browser, where their
 * existing sessions live.
 */
export function navigation(target: string, workbench: string): 'inside' | 'outside' | 'block' {
  const url = URL.parse(target);
  if (!url || url.username || url.password) return 'block';
  if (url.origin === workbench) return 'inside';
  if (url.protocol === 'https:') return 'outside';
  return 'block';
}
