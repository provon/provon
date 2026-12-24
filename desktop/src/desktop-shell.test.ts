import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createShellProtocolHandler,
  inlineScriptCspHashes,
  isExactMainFrameSender,
  isHostedMainFrameSender,
  isShellPageUrl,
  resolveShellRequestPath,
  shellContentSecurityPolicy,
  shellPageUrl,
} from './desktop-shell.js';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function senderEvent(sender: object, frameUrl: string, frame?: object) {
  const mainFrame = frame ?? { url: frameUrl };
  const senderObject = sender as { mainFrame?: unknown; isDestroyed?: () => boolean };
  senderObject.mainFrame ??= mainFrame;
  senderObject.isDestroyed ??= () => false;
  return { sender: senderObject, senderFrame: mainFrame };
}

describe('desktop-shell URLs and senders', () => {
  it('recognizes only provon-shell://app page URLs', () => {
    expect(isShellPageUrl('provon-shell://app/startup', '/startup')).toBe(true);
    expect(isShellPageUrl('provon-shell://app/agents?x=1', '/agents')).toBe(true);
    expect(isShellPageUrl('provon-shell://evil/startup', '/startup')).toBe(false);
    expect(isShellPageUrl('provon-shell://user@app/startup', '/startup')).toBe(false);
    expect(isShellPageUrl('provon-shell:startup', '/startup')).toBe(false);
    expect(isShellPageUrl('file:///tmp/startup.html', '/startup')).toBe(false);
    expect(isShellPageUrl('provon-shell://app/startup', '/server')).toBe(false);
  });

  it('requires exact webContents, mainFrame, and local shell URL for shell senders', () => {
    const contents = { mainFrame: undefined as unknown as object, isDestroyed: () => false };
    const url = shellPageUrl('/agents');
    const event = senderEvent(contents, url);
    expect(isExactMainFrameSender(event, contents, url)).toBe(true);
    expect(isExactMainFrameSender(event, contents, shellPageUrl('/server'))).toBe(false);

    const subframe = senderEvent(contents, url, { url });
    expect(isExactMainFrameSender(subframe, contents, url)).toBe(false);

    const foreignSender = senderEvent({ isDestroyed: () => false }, url);
    expect(isExactMainFrameSender(foreignSender, contents, url)).toBe(false);

    const destroyedContents = {
      mainFrame: event.sender.mainFrame,
      isDestroyed: () => true,
    };
    expect(
      isExactMainFrameSender(
        { sender: destroyedContents, senderFrame: event.senderFrame },
        destroyedContents,
        url,
      ),
    ).toBe(false);
  });

  it('only accepts hosted Workbench main frames for hosted IPC', () => {
    const contents = { mainFrame: undefined as unknown as object, isDestroyed: () => false };
    const hosted = senderEvent(contents, 'https://app.provon.example/projects/p1');
    expect(isHostedMainFrameSender(hosted, contents, 'https://app.provon.example')).toBe(true);
    expect(isHostedMainFrameSender(hosted, contents, 'https://other.example')).toBe(false);

    const shell = senderEvent(contents, shellPageUrl('/browser-sign-in'));
    expect(isHostedMainFrameSender(shell, contents, 'provon-shell://app')).toBe(false);
  });
});

describe('desktop-shell static resolution and CSP', () => {
  it('maps SPA routes to index and asset paths inside root only', () => {
    const root = '/tmp/shell-root';
    expect(resolveShellRequestPath(root, '/startup')).toEqual({ kind: 'index' });
    expect(resolveShellRequestPath(root, '/browser-sign-in')).toEqual({ kind: 'index' });
    expect(resolveShellRequestPath(root, '/index.html')).toEqual({ kind: 'index' });
    expect(resolveShellRequestPath(root, '/foo/../index.html')).toEqual({ kind: 'index' });
    expect(resolveShellRequestPath(root, '/_app/immutable/entry/start.js')).toEqual({
      kind: 'asset',
      filePath: '/tmp/shell-root/_app/immutable/entry/start.js',
    });
    expect(resolveShellRequestPath(root, '/icons/codex.svg')).toEqual({
      kind: 'asset',
      filePath: '/tmp/shell-root/icons/codex.svg',
    });
    expect(resolveShellRequestPath(root, '/missing.js').kind).toBe('asset');
    expect(resolveShellRequestPath(root, '/_app/%2e%2e%2f%2e%2e%2fsecret.js').kind).toBe(
      'not-found',
    );
    expect(resolveShellRequestPath(root, '/icons/%ZZ.svg').kind).toBe('not-found');
    expect(resolveShellRequestPath(root, '/a\\b.js').kind).toBe('not-found');
  });

  it('hashes inline scripts and excludes external scripts from CSP hashes', () => {
    const html =
      '<html><head><script src="/_app/a.js"></script></head>' +
      '<body><script>console.log("boot");</script><script src="/b.js">fallback</script></body></html>';
    const hashes = inlineScriptCspHashes(html);
    expect(hashes).toHaveLength(1);
    const csp = shellContentSecurityPolicy(html);
    expect(csp).toContain(`script-src 'self' '${hashes[0]}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe-inline;');
  });

  it('serves SPA html with CSP, immutable assets with MIME, and 404 for missing assets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'provon-shell-test-'));
    tempDirs.push(dir);
    await mkdir(join(dir, '_app/immutable'), { recursive: true });
    const html = '<!doctype html><script>window.__boot = 1;</script>';
    await writeFile(join(dir, 'index.html'), html);
    await writeFile(join(dir, '_app/immutable/app.js'), 'export const x = 1;');

    const handle = createShellProtocolHandler(dir);
    const page = await handle(new Request('provon-shell://app/agents'));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('content-security-policy')).toContain('sha256-');
    expect(await page.text()).toBe(html);

    for (const indexPath of ['/index.html', '/foo/../index.html']) {
      const indexPage = await handle(new Request(`provon-shell://app${indexPath}`));
      expect(indexPage.status).toBe(200);
      expect(indexPage.headers.get('content-security-policy')).toContain('sha256-');
      expect(await indexPage.text()).toBe(html);
    }

    const asset = await handle(new Request('provon-shell://app/_app/immutable/app.js'));
    expect(asset.status).toBe(200);
    expect(asset.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(asset.headers.get('cache-control')).toContain('immutable');

    const missing = await handle(new Request('provon-shell://app/_app/immutable/missing.js'));
    expect(missing.status).toBe(404);

    const traversal = await handle(
      new Request('provon-shell://app/_app/%2e%2e%2f%2e%2e%2foutside.js'),
    );
    expect(traversal.status).toBe(404);

    const post = await handle(new Request('provon-shell://app/startup', { method: 'POST' }));
    expect(post.status).toBe(405);
  });
});
