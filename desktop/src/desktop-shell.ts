import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

export const SHELL_SCHEME = 'provon-shell';
export const SHELL_HOST = 'app';
export const SHELL_ORIGIN = `${SHELL_SCHEME}://${SHELL_HOST}`;

export const SHELL_PATHS = {
  startup: '/startup',
  browserSignIn: '/browser-sign-in',
  agents: '/agents',
  server: '/server',
  update: '/update',
} as const;

export function shellPageUrl(pathname: string): string {
  return `${SHELL_ORIGIN}${pathname}`;
}

/** Parses a `provon-shell://app` URL, rejecting credentials, ports, and foreign hosts. */
export function parseShellUrl(value: string | URL): URL | null {
  try {
    const url = typeof value === 'string' ? new URL(value) : value;
    if (
      url.protocol !== `${SHELL_SCHEME}:` ||
      url.hostname !== SHELL_HOST ||
      url.username ||
      url.password ||
      url.port
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function isShellPageUrl(value: string, pathname?: string): boolean {
  const url = parseShellUrl(value);
  if (!url) return false;
  return pathname === undefined || url.pathname === pathname;
}

/** The hosted Workbench origin only; local shell pages never qualify. */
export function isHostedWorkbenchUrl(value: string, workbench: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol !== `${SHELL_SCHEME}:` && url.protocol !== 'file:' && url.origin === workbench
    );
  } catch {
    return false;
  }
}

export interface SenderFrameLike {
  readonly url: string;
}

export interface WebContentsLike {
  readonly mainFrame: SenderFrameLike;
  isDestroyed(): boolean;
}

export interface IpcSenderLike {
  readonly sender: WebContentsLike;
  readonly senderFrame: SenderFrameLike | null;
}

/** Exact main-frame match on a specific local shell page URL. */
export function isExactMainFrameSender(
  event: IpcSenderLike,
  expectedWebContents: WebContentsLike | undefined,
  expectedUrl: string,
): boolean {
  return Boolean(
    expectedWebContents &&
    !expectedWebContents.isDestroyed() &&
    event.sender === expectedWebContents &&
    event.senderFrame !== null &&
    event.senderFrame === expectedWebContents.mainFrame &&
    event.senderFrame.url === expectedUrl,
  );
}

/** Exact main-frame match on the hosted Workbench origin (never local shell pages). */
export function isHostedMainFrameSender(
  event: IpcSenderLike,
  expectedWebContents: WebContentsLike | undefined,
  workbench: string,
): boolean {
  return Boolean(
    expectedWebContents &&
    !expectedWebContents.isDestroyed() &&
    event.sender === expectedWebContents &&
    event.senderFrame !== null &&
    event.senderFrame === expectedWebContents.mainFrame &&
    isHostedWorkbenchUrl(event.senderFrame.url, workbench),
  );
}

export type ShellRequestTarget =
  | { readonly kind: 'index' }
  | { readonly kind: 'asset'; readonly filePath: string }
  | { readonly kind: 'not-found' };

const SCRIPT_TAG = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const SRC_ATTRIBUTE = /\bsrc\s*=/i;

/** SHA-256 CSP source expressions for every inline <script> body in the document. */
export function inlineScriptCspHashes(html: string): string[] {
  const hashes = new Set<string>();
  for (const match of html.matchAll(SCRIPT_TAG)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    if (SRC_ATTRIBUTE.test(attrs) || body.length === 0) continue;
    hashes.add(`sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}`);
  }
  return [...hashes];
}

export function shellContentSecurityPolicy(html: string): string {
  const hashes = inlineScriptCspHashes(html);
  const scriptSrc = ['self', ...hashes].map((part) => (part === 'self' ? "'self'" : `'${part}'`));
  return [
    "default-src 'none'",
    `script-src ${scriptSrc.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function hasFileExtension(pathname: string): boolean {
  const segment = pathname.slice(pathname.lastIndexOf('/') + 1);
  return segment.includes('.');
}

/** Maps a shell URL pathname to an immutable asset file or the SPA document, never escaping root. */
export function resolveShellRequestPath(
  shellRoot: string,
  rawPathname: string,
): ShellRequestTarget {
  if (!rawPathname.startsWith('/') || rawPathname.includes('\\') || rawPathname.includes('\0')) {
    return { kind: 'not-found' };
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    return { kind: 'not-found' };
  }
  if (pathname.includes('\\') || pathname.includes('\0')) return { kind: 'not-found' };

  if (!pathname.startsWith('/_app/') && !hasFileExtension(pathname)) {
    return { kind: 'index' };
  }

  const root = resolve(shellRoot);
  const filePath = resolve(root, `.${pathname}`);
  if (!filePath.startsWith(`${root}${sep}`)) return { kind: 'not-found' };
  // The SPA document must always go through the CSP-bearing index response,
  // including /index.html and paths that normalize to it.
  if (filePath === resolve(root, 'index.html')) return { kind: 'index' };
  return { kind: 'asset', filePath };
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

export function mimeTypeForPath(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return MIME_TYPES[filePath.slice(dot).toLowerCase()] ?? 'application/octet-stream';
}

/** Serves the bundled static SvelteKit SPA for `provon-shell://app` requests. */
export function createShellProtocolHandler(
  shellRoot: string,
): (request: Request) => Promise<Response> {
  let cachedHtml: { content: string; csp: string } | undefined;

  const loadIndex = async () => {
    if (!cachedHtml) {
      const content = await readFile(resolve(shellRoot, 'index.html'), 'utf8');
      cachedHtml = { content, csp: shellContentSecurityPolicy(content) };
    }
    return cachedHtml;
  };

  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    const url = parseShellUrl(request.url);
    if (!url) return new Response('Bad Request', { status: 400 });
    const target = resolveShellRequestPath(shellRoot, url.pathname);
    const baseHeaders = { 'X-Content-Type-Options': 'nosniff' };

    if (target.kind === 'not-found') {
      return new Response('Not Found', {
        status: 404,
        headers: { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    if (target.kind === 'index') {
      try {
        const index = await loadIndex();
        return new Response(request.method === 'HEAD' ? null : index.content, {
          status: 200,
          headers: {
            ...baseHeaders,
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': index.csp,
            'Cache-Control': 'no-store',
          },
        });
      } catch {
        return new Response('Desktop shell bundle is missing', {
          status: 503,
          headers: { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    }

    try {
      const bytes = await readFile(target.filePath);
      return new Response(request.method === 'HEAD' ? null : new Uint8Array(bytes), {
        status: 200,
        headers: {
          ...baseHeaders,
          'Content-Type': mimeTypeForPath(target.filePath),
          'Cache-Control': target.filePath.includes(`${sep}_app${sep}immutable${sep}`)
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        },
      });
    } catch {
      return new Response('Not Found', {
        status: 404,
        headers: { ...baseHeaders, 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }
  };
}
