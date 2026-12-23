import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

if (!process.versions.electron) {
  const home = await mkdtemp(join(tmpdir(), 'provon-cloud-smoke-'));
  try {
    await mkdir(join(home, '.claude'), { recursive: true });
    await mkdir(join(home, '.codex'), { recursive: true });
    const dshProfile = join(home, '.dsh', 'profiles', 'desktop');
    await mkdir(dshProfile, { recursive: true });
    await writeFile(
      join(dshProfile, 'package.json'),
      JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } }),
    );
    await writeFile(join(dshProfile, 'cordis.patch.yml'), '[]\n');
    await writeFile(join(dshProfile, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    const bin = join(home, 'bin');
    await mkdir(bin, { recursive: true });
    const fakeDsh = join(bin, 'dsh');
    await writeFile(
      fakeDsh,
      `#!/bin/sh
set -eu
profile=""
action=""
while [ $# -gt 0 ]; do
  case "$1" in
    --profile) profile="$2"; shift 2 ;;
    plugin) shift ;;
    add|remove) action="$1"; shift 2 ;;
    *) shift ;;
  esac
done
if [ -z "$profile" ]; then
  for dir in "$HOME/.dsh/profiles"/*; do
    [ -d "$dir" ] || continue
    name="$(basename "$dir")"
    if [ -z "$profile" ]; then profile="$name"; elif [ "$profile" != "$name" ]; then
      echo "Multiple dsh profiles exist" >&2
      exit 1
    fi
  done
fi
[ -n "$profile" ] || profile="default"
dir="$HOME/.dsh/profiles/$profile"
mkdir -p "$dir"
case "$action" in
  add)
    printf '%s\\n' '{"name":"dsh-profile-'"$profile"'","private":true,"dependencies":{"@provon/dsh":"link:/tmp/provon"},"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base","@provon/dsh"]}}}' > "$dir/package.json"
    ;;
  remove)
    printf '%s\\n' '{"name":"dsh-profile-'"$profile"'","private":true,"dependencies":{},"dsh":{"profile":{"bundles":["@deepseek-ai/dsh-base"]}}}' > "$dir/package.json"
    ;;
  *) echo "unsupported dsh command" >&2; exit 1 ;;
esac
`,
      { mode: 0o755 },
    );
    const child = spawn(
      createRequire(import.meta.url)('electron'),
      [fileURLToPath(import.meta.url)],
      {
        stdio: 'inherit',
        cwd: home,
        timeout: 60_000,
        killSignal: 'SIGKILL',
        env: {
          HOME: home,
          PATH: `${bin}:/usr/bin:/bin`,
          SHELL: '/bin/zsh',
          TMPDIR: tmpdir(),
          PROVON_DESKTOP_USER_DATA: join(home, 'app'),
          PROVON_DESKTOP_CLI_PREFIX: join(home, 'cli'),
        },
      },
    );
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, 'Electron smoke failed');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
} else {
  // Electron marks the app ready after its main module has finished loading.
  void smoke().catch(async (error) => {
    console.error(error);
    (await import('electron')).app.exit(1);
  });
}

async function smoke() {
  const { app, BrowserWindow, shell } = await import('electron');
  const externalUrls = [];

  const pages = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    const url = new URL(req.url, 'http://127.0.0.1');
    const authenticated = req.headers.cookie?.includes('smoke=authenticated');
    if (url.pathname === '/') {
      res.writeHead(302, { location: authenticated ? '/dashboard' : '/login' });
      return res.end();
    }
    if (url.pathname === '/login') {
      const apiOrigin = JSON.stringify(process.env.PROVON_DESKTOP_API_URL);
      return res.end(`<!doctype html>
<title>Sign in</title>
<form id="email-form">
  <input id="email" name="email" type="email" autocomplete="username" />
  <input id="password" name="password" type="password" autocomplete="current-password" />
  <button id="submit" type="submit">Sign in</button>
</form>
<button id="google" type="button" onclick="window.provonDesktop.signInWithProvider('google', '/projects/selected/dashboard')">Continue with Google</button>
<script>
  document.getElementById('email-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const response = await fetch(${apiOrigin} + '/v1/auth/sessions', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: document.getElementById('email').value,
        password: document.getElementById('password').value,
        callbackUrl: '/'
      })
    });
    const body = await response.json();
    if (response.ok) window.location.href = body.redirectTo;
    else document.title = 'Sign in failed';
  });
</script>`);
    }
    if (url.pathname === '/projects/selected/dashboard') {
      return res.end(
        '<title>Cloud project</title><p>Selected project</p><a id="privacy" href="https://provon.dev/privacy">Privacy</a>',
      );
    }
    if (url.pathname === '/projects/other/dashboard') {
      return res.end('<title>Other project</title><p>Other project</p>');
    }
    if (url.pathname === '/onboarding') {
      return res.end('<title>Onboarding connect</title><p>Connect step</p>');
    }
    if (url.pathname === '/settings') {
      return res.end('<title>Settings</title><p>Settings</p>');
    }
    if (url.pathname === '/open-app') {
      return res.end('<title>Provon Desktop</title><p>Signed in to Provon Desktop</p>');
    }
    res.writeHead(404);
    res.end('<title>Not found</title>');
  });

  const keys = new Map();
  const creations = [];
  const revocations = [];
  let nextKey = 1;

  const api = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const authenticated = req.headers.cookie?.includes('smoke=authenticated');
    res.setHeader('access-control-allow-origin', process.env.PROVON_DESKTOP_WORKBENCH_URL);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    if (url.pathname === '/_workspace/session') {
      if (!authenticated) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      res.setHeader('content-type', 'application/json');
      return res.end(
        JSON.stringify({
          user: {
            id: 'user_1',
            email: 'smoke@example.test',
            name: 'Smoke User',
            organizations: [],
            canCreateOrganizations: true,
          },
          expires: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      );
    }
    if (url.pathname === '/v1/auth/sessions' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const input = JSON.parse(body);
        if (input.email === 'smoke@example.test' && input.password === 'password123') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'set-cookie': 'smoke=authenticated; Path=/; HttpOnly; SameSite=Lax',
          });
          res.end(
            JSON.stringify({
              redirectTo: `${process.env.PROVON_DESKTOP_WORKBENCH_URL}/projects/selected/dashboard`,
            }),
          );
        } else {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end('{"error":"invalid_credentials"}');
        }
      });
      return;
    }
    if (url.pathname === '/v1/auth/user-access/authorize' && req.method === 'GET') {
      const clientId = url.searchParams.get('client_id');
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';
      const state = url.searchParams.get('state') ?? '';
      const challenge = url.searchParams.get('code_challenge') ?? '';
      if (
        clientId !== 'provon-desktop' ||
        !redirectUri.startsWith('http://127.0.0.1:') ||
        !state ||
        challenge.length !== 43 ||
        url.searchParams.get('code_challenge_method') !== 'S256'
      ) {
        res.writeHead(400);
        return res.end('invalid authorize request');
      }
      if (req.headers['x-smoke-browser'] !== 'authenticated') {
        const login = new URL('/login', process.env.PROVON_DESKTOP_WORKBENCH_URL);
        login.searchParams.set('callbackUrl', `/authorize?${url.searchParams.toString()}`);
        const provider = url.searchParams.get('provider');
        if (provider) login.searchParams.set('provider', provider);
        res.writeHead(303, { location: login.toString() });
        return res.end();
      }
      const callback = new URL(redirectUri);
      callback.searchParams.set('code', 'udh_provon_smoke');
      callback.searchParams.set('state', state);
      res.writeHead(303, { location: callback.toString() });
      return res.end();
    }
    if (url.pathname === '/v1/auth/user-access/session' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const form = new URLSearchParams(body);
        if (
          form.get('client_id') !== 'provon-desktop' ||
          form.get('grant_type') !== 'authorization_code' ||
          form.get('code') !== 'udh_provon_smoke' ||
          !form.get('code_verifier') ||
          !form.get('redirect_uri')?.startsWith('http://127.0.0.1:')
        ) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end('{"error":"invalid_grant"}');
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'smoke=authenticated; Path=/; HttpOnly; SameSite=Lax',
        });
        res.end('{"ok":true}');
      });
      return;
    }
    if (!authenticated) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{}');
    }
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/v1/workspace') {
      return res.end(
        JSON.stringify({
          organizations: [
            { id: 'org', slug: 'demo', name: 'Demo', kind: 'standard', role: 'OWNER' },
          ],
          projects: [
            {
              id: 'p1',
              slug: 'other',
              name: 'Other',
              organizationId: 'org',
              role: 'OWNER',
              description: '',
              activatedAt: 1,
            },
            {
              id: 'p2',
              slug: 'selected',
              name: 'Selected',
              organizationId: 'org',
              role: 'OWNER',
              description: '',
              activatedAt: 1,
            },
          ],
        }),
      );
    }
    const listMatch = /^\/v1\/projects\/([^/]+)\/api-keys$/.exec(url.pathname);
    if (listMatch) {
      const projectId = decodeURIComponent(listMatch[1]);
      if (req.method === 'POST') {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          const input = JSON.parse(body);
          const id = `key_${nextKey++}`;
          const record = {
            id,
            organizationId: 'org',
            projectId,
            capabilities: input.capabilities,
            maskedSecretKey: 'pvk_***',
            name: input.name,
            createdByUserId: 'user_1',
            createdAt: Date.now(),
            lastUsedAt: null,
            secretKey: `pvk_smoke_${id}`,
          };
          keys.set(id, record);
          creations.push(record);
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify(record));
        });
        return;
      }
      const apiKeys = [...keys.values()]
        .filter((key) => key.projectId === projectId)
        .map(({ secretKey: _secretKey, ...view }) => view);
      return res.end(
        JSON.stringify({
          project: { id: projectId, organizationId: 'org', name: projectId, role: 'OWNER' },
          apiKeys,
        }),
      );
    }
    const deleteMatch = /^\/v1\/projects\/([^/]+)\/api-keys\/([^/]+)$/.exec(url.pathname);
    if (deleteMatch && req.method === 'DELETE') {
      const id = decodeURIComponent(deleteMatch[2]);
      keys.delete(id);
      revocations.push(id);
      return res.end('{"ok":true}');
    }
    res.writeHead(404);
    res.end('{}');
  });

  async function serve(server) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  }
  process.env.PROVON_DESKTOP_WORKBENCH_URL = await serve(pages);
  process.env.PROVON_DESKTOP_API_URL = await serve(api);

  let browserAutoComplete = true;
  shell.openExternal = async (target) => {
    externalUrls.push(target);
    if (!target.startsWith(`${process.env.PROVON_DESKTOP_API_URL}/v1/auth/user-access/authorize`)) {
      return;
    }
    if (!browserAutoComplete) return;
    const authorizeUrl = new URL(target);
    assert.equal(authorizeUrl.searchParams.get('provider'), 'google');
    // Without a Provon browser session the API sends the browser to the
    // Workbench sign-in page with the clicked provider hint preserved.
    const unauthenticated = await fetch(target, { redirect: 'manual' });
    assert.equal(unauthenticated.status, 303);
    const loginRedirect = new URL(unauthenticated.headers.get('location'));
    assert.equal(loginRedirect.origin, process.env.PROVON_DESKTOP_WORKBENCH_URL);
    assert.equal(loginRedirect.pathname, '/login');
    assert.equal(loginRedirect.searchParams.get('provider'), 'google');
    assert.match(loginRedirect.searchParams.get('callbackUrl') ?? '', /^\/authorize\?/);
    // Simulate the browser completing Google sign-in and approving desktop access.
    const approved = await fetch(target, {
      redirect: 'manual',
      headers: { 'x-smoke-browser': 'authenticated' },
    });
    assert.equal(approved.status, 303);
    const callback = approved.headers.get('location');
    assert.ok(callback?.startsWith('http://127.0.0.1:'));
    const completed = await fetch(callback);
    assert.equal(completed.status, 200);
  };

  // Seed files from the retired local-server build; startup must remove them.
  const legacyUserData = process.env.PROVON_DESKTOP_USER_DATA;
  await mkdir(join(legacyUserData, 'data'), { recursive: true });
  await mkdir(join(legacyUserData, 'secrets'), { recursive: true });
  await mkdir(join(legacyUserData, 'cli'), { recursive: true });
  await writeFile(join(legacyUserData, 'data/meta.db'), 'legacy');
  await writeFile(join(legacyUserData, 'secrets/local-owner-password'), 'secret');
  await writeFile(join(legacyUserData, 'cli/config.json'), '{}');
  await writeFile(join(legacyUserData, 'runtime-state.json'), '{"port":43123}');
  await writeFile(join(legacyUserData, 'desktop-settings.json'), '{"port":43123}');
  await writeFile(join(legacyUserData, 'window-state.json'), '{}');

  await import('../dist/main.js');
  async function until(check, label, timeoutMs = 20_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await check();
      if (value) return value;
      await delay(50);
    }
    throw new Error(`Timed out waiting for ${label}`);
  }
  const hookCommands = (settings) =>
    Object.values(settings.hooks ?? {})
      .flat()
      .flatMap((entry) => (entry.hooks ?? []).map((hook) => String(hook.command ?? '')));
  const mainWindow = () =>
    BrowserWindow.getAllWindows().find(
      (entry) =>
        !entry.isDestroyed() &&
        !entry.getURL().includes('agents.html') &&
        !entry.getURL().includes('server.html'),
    );
  const agentsWindow = () =>
    BrowserWindow.getAllWindows().find(
      (entry) => !entry.isDestroyed() && entry.getURL().includes('agents.html'),
    );
  const serverWindow = () =>
    BrowserWindow.getAllWindows().find(
      (entry) => !entry.isDestroyed() && entry.getURL().includes('server.html'),
    );

  // 1. No session: the Workbench login page renders in the desktop window.
  await until(() => mainWindow()?.webContents.getTitle() === 'Sign in', 'Workbench login page');
  assert.equal(
    mainWindow().webContents.getURL(),
    `${process.env.PROVON_DESKTOP_WORKBENCH_URL}/login`,
  );
  for (const legacyEntry of [
    'data',
    'secrets',
    'cli',
    'runtime-state.json',
    'desktop-settings.json',
    'window-state.json',
  ]) {
    assert.equal(
      existsSync(join(legacyUserData, legacyEntry)),
      false,
      `legacy ${legacyEntry} removed`,
    );
  }
  assert.equal(externalUrls.length, 0);
  assert.equal(
    await mainWindow().webContents.executeJavaScript(
      'typeof window.provonDesktop.signInWithProvider',
    ),
    'function',
  );

  // 2. Email/password sign-in stays in the desktop window.
  await mainWindow().webContents.executeJavaScript(`(() => {
    document.getElementById('email').value = 'smoke@example.test';
    document.getElementById('password').value = 'password123';
    document.getElementById('email-form').requestSubmit();
  })()`);
  await until(
    () => mainWindow()?.webContents.getTitle() === 'Cloud project',
    'Workbench project page after password sign-in',
  );
  const cookies = await mainWindow().webContents.session.cookies.get({
    url: process.env.PROVON_DESKTOP_WORKBENCH_URL,
  });
  assert.ok(cookies.some((cookie) => cookie.name === 'smoke' && cookie.value === 'authenticated'));
  assert.equal(externalUrls.length, 0);
  assert.equal(await mainWindow().webContents.executeJavaScript('typeof require'), 'undefined');

  // 3. Third-party sign-in opens the default browser; Back returns to the login page.
  await mainWindow().webContents.session.clearStorageData({ storages: ['cookies'] });
  await mainWindow().webContents.loadURL(`${process.env.PROVON_DESKTOP_WORKBENCH_URL}/login`);
  await until(
    () => mainWindow()?.webContents.getTitle() === 'Sign in',
    'Workbench login page after clearing cookies',
  );
  browserAutoComplete = false;
  await mainWindow().webContents.executeJavaScript('document.getElementById("google").click()');
  await until(() => mainWindow()?.webContents.getURL().includes('sign-in.html'), 'waiting page');
  await until(
    async () =>
      (await mainWindow().webContents.executeJavaScript(
        'document.getElementById("title").textContent',
      )) === 'Sign in with Google in your browser',
    'waiting title',
  );
  assert.ok(
    externalUrls.some(
      (url) => url.includes('/v1/auth/user-access/authorize') && url.includes('provider=google'),
    ),
    'third-party sign-in URL was opened in the default browser',
  );
  await mainWindow().webContents.executeJavaScript('document.getElementById("back").click()');
  await until(() => mainWindow()?.webContents.getTitle() === 'Sign in', 'back to Workbench login');
  const backUrl = new URL(mainWindow().webContents.getURL());
  assert.equal(backUrl.origin, process.env.PROVON_DESKTOP_WORKBENCH_URL);
  assert.equal(backUrl.pathname, '/login');
  assert.equal(backUrl.searchParams.get('callbackUrl'), '/projects/selected/dashboard');

  // 4. Completing third-party sign-in in the browser hands the session back to Electron.
  browserAutoComplete = true;
  await mainWindow().webContents.executeJavaScript('document.getElementById("google").click()');
  await until(
    () => mainWindow()?.webContents.getTitle() === 'Cloud project',
    'Workbench project page after browser sign-in',
  );
  const browserCookies = await mainWindow().webContents.session.cookies.get({
    url: process.env.PROVON_DESKTOP_WORKBENCH_URL,
  });
  assert.ok(
    browserCookies.some((cookie) => cookie.name === 'smoke' && cookie.value === 'authenticated'),
  );
  assert.equal(
    await mainWindow().webContents.executeJavaScript(
      'typeof window.provonDesktop.openAgentManager',
    ),
    'function',
  );
  assert.equal(
    await mainWindow().webContents.executeJavaScript(
      'typeof window.provonDesktop.agentConnections',
    ),
    'function',
  );
  assert.deepEqual(
    await mainWindow().webContents.executeJavaScript('window.provonDesktop.agentConnections()'),
    [],
  );
  assert.equal(creations.length, 0);

  // 3. External links open in the system browser instead of replacing the Workbench.
  await mainWindow().webContents.executeJavaScript('document.getElementById("privacy").click()');
  await until(
    async () => externalUrls.includes('https://provon.dev/privacy'),
    'external privacy link',
  );
  assert.equal(mainWindow()?.webContents.getTitle(), 'Cloud project');

  // 4. Launching installs the bundled `provon` command on PATH so the
  // Workbench's terminal instructions work before any agent is connected.
  const terminalLauncher = join(process.env.PROVON_DESKTOP_CLI_PREFIX, 'bin', 'provon');
  await until(() => existsSync(terminalLauncher), 'terminal launcher');
  const shellConfig = await readFile(join(process.env.HOME, '.zshrc'), 'utf8');
  assert.ok(
    shellConfig.includes(
      'export PATH="' + join(process.env.PROVON_DESKTOP_CLI_PREFIX, 'bin') + ':$PATH"',
    ),
  );

  // 5. Open the native Agents window from the injected Workbench bridge.
  await mainWindow().webContents.executeJavaScript('window.provonDesktop.openAgentManager()');
  await until(
    () => agentsWindow()?.webContents.getTitle() === 'Agents on This Computer · Provon',
    'Agents window',
  );
  await until(
    async () =>
      (await agentsWindow().webContents.executeJavaScript(
        'document.querySelectorAll(".agent:not(.disabled)").length',
      )) === 3,
    'detected agent list',
  );
  assert.equal(
    await agentsWindow().webContents.executeJavaScript(
      '[...document.querySelectorAll(".agent")].every((entry) => Boolean(entry.querySelector("svg.agent-icon")))',
    ),
    true,
    'every agent row shows its agent icon',
  );
  const projectBanner = await agentsWindow().webContents.executeJavaScript(
    'document.getElementById("project").textContent',
  );
  assert.match(projectBanner, /Demo \/ Selected/);
  const agentsHint = () =>
    agentsWindow().webContents.executeJavaScript('document.getElementById("hint").textContent');
  assert.equal(await agentsHint(), 'Select an agent to connect or disconnect.');

  // Without an open project, rows cannot be selected for connecting and the
  // window says what to do instead of leaving disabled buttons unexplained.
  await mainWindow().webContents.loadURL(`${process.env.PROVON_DESKTOP_WORKBENCH_URL}/settings`);
  await until(
    async () =>
      (await agentsWindow().webContents.executeJavaScript(
        'document.getElementById("project").textContent',
      )) === 'Open a project to connect',
    'no-project Agents state',
  );
  assert.equal(
    await agentsWindow().webContents.executeJavaScript(
      'document.querySelectorAll(".agent input:not(:disabled)").length',
    ),
    0,
    'agent rows are not selectable without a project',
  );
  assert.equal(await agentsHint(), 'Open a project in Provon, then refresh.');
  await mainWindow().webContents.loadURL(
    `${process.env.PROVON_DESKTOP_WORKBENCH_URL}/projects/selected/dashboard`,
  );
  await until(
    async () =>
      (
        await agentsWindow().webContents.executeJavaScript(
          'document.getElementById("project").textContent',
        )
      ).includes('Demo / Selected'),
    'project restored in Agents window',
  );

  async function selectAgent(name) {
    await agentsWindow().webContents.executeJavaScript(`(() => {
      const row = [...document.querySelectorAll('.agent')].find((entry) => entry.querySelector('.name')?.textContent === ${JSON.stringify(name)});
      if (!row) throw new Error('agent row not found: ' + ${JSON.stringify(name)});
      const checkbox = row.querySelector('input');
      checkbox.checked = true;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  }
  async function clickAgentsButton(id) {
    await agentsWindow().webContents.executeJavaScript(
      `document.getElementById(${JSON.stringify(id)}).click()`,
    );
  }
  const agentsSnapshot = () =>
    agentsWindow().webContents.executeJavaScript(
      '({ busy: document.body.dataset.busy, message: document.getElementById("message").textContent })',
    );
  async function runAgentsAction(id, doneText) {
    await clickAgentsButton(id);
    await until(async () => {
      const snapshot = await agentsSnapshot();
      return snapshot.busy === 'false' && snapshot.message === doneText;
    }, `completed state ${doneText}`);
  }
  async function refreshAgents() {
    await clickAgentsButton('refresh');
    await until(async () => {
      const snapshot = await agentsSnapshot();
      return snapshot.busy === 'false' && snapshot.message === '';
    }, 'agents refreshed');
  }

  // 6. Connect only Claude Code; Codex stays untouched.
  await mainWindow().webContents.executeJavaScript(
    'window.__agentConnections = null; window.provonDesktop.onAgentConnectionsChanged((agents) => { window.__agentConnections = agents; }); true;',
  );
  await selectAgent('Claude Code');
  await runAgentsAction('connect', 'Connected.');
  assert.equal(creations.length, 1);
  assert.deepEqual(
    await mainWindow().webContents.executeJavaScript('window.provonDesktop.agentConnections()'),
    [{ agent: 'claude-code', projectId: 'p2' }],
  );
  await until(
    async () =>
      JSON.stringify(
        await mainWindow().webContents.executeJavaScript('window.__agentConnections'),
      ) === JSON.stringify([{ agent: 'claude-code', projectId: 'p2' }]),
    'local agent connection update',
  );
  assert.match(creations[0].name, /^Desktop Agent Hooks \(/);
  const claudeSettings = JSON.parse(
    await readFile(join(process.env.HOME, '.claude/settings.json'), 'utf8'),
  );
  assert.ok(hookCommands(claudeSettings).some((command) => command.includes('"project_id":"p2"')));
  assert.equal(existsSync(join(process.env.HOME, '.codex/hooks.json')), false);
  const profile = JSON.parse(
    await readFile(join(process.env.PROVON_DESKTOP_USER_DATA, 'cloud-cli/config.json'), 'utf8'),
  );
  assert.equal(profile.profiles[profile.activeProfile].projectId, 'p2');
  assert.equal(
    await agentsWindow().webContents.executeJavaScript(
      'document.querySelectorAll(".agent input:checked").length',
    ),
    0,
    'successful connect clears the selection',
  );
  const claudeBadge = await agentsWindow().webContents.executeJavaScript(`(() => {
    const row = [...document.querySelectorAll('.agent')].find((entry) => entry.querySelector('.name')?.textContent === 'Claude Code');
    return { text: row.querySelector('.status').textContent, title: row.querySelector('.status').title };
  })()`);
  assert.equal(claudeBadge.text, 'Connected');
  assert.match(claudeBadge.title, /Connected to Demo \/ Selected/);

  // 7. Reconnecting to the same project reuses the device key.
  await refreshAgents();
  await selectAgent('Claude Code');
  await runAgentsAction('connect', 'Connected.');
  assert.equal(creations.length, 1);

  // 8. The onboarding connect step carries the project; switching updates the open Agents window and revokes the old key.
  await mainWindow().webContents.loadURL(
    `${process.env.PROVON_DESKTOP_WORKBENCH_URL}/onboarding?step=connect&project=other`,
  );
  await until(
    () => mainWindow()?.webContents.getTitle() === 'Onboarding connect',
    'onboarding page',
  );
  await until(
    async () =>
      (
        await agentsWindow().webContents.executeJavaScript(
          'document.getElementById("project").textContent',
        )
      ).includes('Demo / Other'),
    'onboarding project in Agents window',
  );
  await selectAgent('Claude Code');
  await runAgentsAction('connect', 'Connected.');
  assert.equal(creations.length, 2);
  await until(async () => revocations.includes(creations[0].id), 'old key revoked');
  const switchedSettings = JSON.parse(
    await readFile(join(process.env.HOME, '.claude/settings.json'), 'utf8'),
  );
  assert.ok(
    hookCommands(switchedSettings).some((command) => command.includes('"project_id":"p1"')),
  );
  const switchedProfile = JSON.parse(
    await readFile(join(process.env.PROVON_DESKTOP_USER_DATA, 'cloud-cli/config.json'), 'utf8'),
  );
  assert.equal(switchedProfile.profiles[switchedProfile.activeProfile].projectId, 'p1');

  // Same-document Workbench navigation also updates the open Agents window.
  await mainWindow().webContents.executeJavaScript(
    `history.pushState({}, '', '/projects/selected/dashboard')`,
  );
  await until(
    async () =>
      (
        await agentsWindow().webContents.executeJavaScript(
          'document.getElementById("project").textContent',
        )
      ).includes('Demo / Selected'),
    'in-page project sync',
  );
  await mainWindow().webContents.executeJavaScript(
    `history.pushState({}, '', '/projects/other/dashboard')`,
  );
  await until(
    async () =>
      (
        await agentsWindow().webContents.executeJavaScript(
          'document.getElementById("project").textContent',
        )
      ).includes('Demo / Other'),
    'in-page project restore',
  );

  // 9. Disconnect removes hooks, clears the desktop CLI profile, and keeps the project banner.
  await selectAgent('Claude Code');
  await runAgentsAction('disconnect', 'Disconnected.');
  assert.deepEqual(
    await mainWindow().webContents.executeJavaScript('window.provonDesktop.agentConnections()'),
    [],
  );
  await until(async () => revocations.includes(creations[1].id), 'disconnected key revoked');
  const afterDisconnect = await readFile(join(process.env.HOME, '.claude/settings.json'), 'utf8');
  assert.ok(!afterDisconnect.includes('project_id'));
  assert.equal(
    existsSync(join(process.env.PROVON_DESKTOP_USER_DATA, 'cloud-cli/config.json')),
    false,
  );
  assert.match(
    await agentsWindow().webContents.executeJavaScript(
      'document.getElementById("project").textContent',
    ),
    /Demo \/ Other/,
  );

  // 10. DeepSeek Harness connects through the plugin surface and disconnects per profile.
  await selectAgent('DeepSeek Harness');
  await runAgentsAction('connect', 'Connected.');
  assert.equal(creations.length, 3);
  const dshPatchPath = join(process.env.HOME, '.dsh/profiles/desktop/cordis.patch.yml');
  const dshPatch = await readFile(dshPatchPath, 'utf8');
  assert.ok(dshPatch.includes('id: provon'));
  assert.ok(dshPatch.includes('projectId: p1'));
  assert.ok(dshPatch.includes(`apiKey: pvk_smoke_${creations[2].id}`));
  const dshBadge = await agentsWindow().webContents.executeJavaScript(`(() => {
    const row = [...document.querySelectorAll('.agent')].find((entry) => entry.querySelector('.name')?.textContent === 'DeepSeek Harness');
    return { text: row.querySelector('.status').textContent, title: row.querySelector('.status').title };
  })()`);
  assert.equal(dshBadge.text, 'Connected');
  assert.match(dshBadge.title, /Connected to Demo \/ Other/);
  await selectAgent('DeepSeek Harness');
  await runAgentsAction('disconnect', 'Disconnected.');
  await until(async () => revocations.includes(creations[2].id), 'DeepSeek Harness key revoked');
  const clearedPatch = await readFile(dshPatchPath, 'utf8');
  assert.ok(!clearedPatch.includes('id: provon'));
  assert.ok(!clearedPatch.includes('pvk_smoke_'));
  const dshDisconnected = await agentsWindow().webContents.executeJavaScript(`(() => {
    const row = [...document.querySelectorAll('.agent')].find((entry) => entry.querySelector('.name')?.textContent === 'DeepSeek Harness');
    return row.querySelector('.status').textContent;
  })()`);
  assert.equal(dshDisconnected, 'Not connected');

  // 11. Signing out confirms, disconnects agents, and clears local credentials.
  await selectAgent('Claude Code');
  await runAgentsAction('connect', 'Connected.');
  assert.equal(creations.length, 4);
  const { dialog } = await import('electron');
  let signOutResponse = 1;
  dialog.showMessageBox = async () => ({ response: signOutResponse });
  const prepareSignOut = () =>
    mainWindow().webContents.executeJavaScript('window.provonDesktop.prepareSignOut()');
  assert.equal(await prepareSignOut(), false);
  assert.ok(
    (await readFile(join(process.env.HOME, '.claude/settings.json'), 'utf8')).includes(
      'project_id',
    ),
  );
  signOutResponse = 0;
  assert.equal(await prepareSignOut(), true);
  assert.ok(
    !(await readFile(join(process.env.HOME, '.claude/settings.json'), 'utf8')).includes(
      'project_id',
    ),
  );
  await until(async () => revocations.includes(creations[3].id), 'sign-out key revoked');
  assert.equal(
    existsSync(join(process.env.PROVON_DESKTOP_USER_DATA, 'cloud-cli/config.json')),
    false,
  );
  const signedOutState = JSON.parse(
    await readFile(join(process.env.PROVON_DESKTOP_USER_DATA, 'agent-connections.json'), 'utf8'),
  );
  assert.deepEqual(signedOutState.keys, {});
  assert.deepEqual(signedOutState.agents, []);

  // 11. Server settings accept custom origins, validate URLs, and respect active overrides.
  const { Menu } = await import('electron');
  const applicationMenu = Menu.getApplicationMenu();
  if (process.platform === 'darwin') {
    const checkUpdates = applicationMenu.items
      .find((item) => item.label === 'Provon')
      ?.submenu.items.find((item) => item.label === 'Check for Updates…');
    assert.ok(checkUpdates, 'Check for Updates… menu item');
    let updateDialog;
    const originalShowMessageBox = dialog.showMessageBox;
    dialog.showMessageBox = async (...args) => {
      const options = args[args.length - 1];
      if (options?.title === 'Software Update') {
        updateDialog = options;
        return { response: options.cancelId ?? 0, checkboxChecked: false };
      }
      return originalShowMessageBox.apply(dialog, args);
    };
    try {
      checkUpdates.click();
      await until(() => updateDialog, 'unavailable update dialog');
      assert.equal(updateDialog.message, 'Could not check for updates.');
      assert.match(updateDialog.detail, /not available/);
    } finally {
      dialog.showMessageBox = originalShowMessageBox;
    }
  }
  const workspaceMenu = Menu.getApplicationMenu().items.find((item) => item.label === 'Workspace');
  workspaceMenu.submenu.items.find((item) => item.label === 'Change Server…').click();
  await until(() => serverWindow()?.webContents.getTitle() === 'Server · Provon', 'Server window');
  const serverState = await serverWindow().webContents.executeJavaScript(
    'window.provonLocal.remote.get()',
  );
  assert.equal(serverState.ok, true);
  assert.equal(serverState.state.effective.workbench, process.env.PROVON_DESKTOP_WORKBENCH_URL);
  assert.equal(serverState.state.effective.api, process.env.PROVON_DESKTOP_API_URL);
  assert.equal(serverState.state.overrides.workbench, 'env');
  assert.equal(serverState.state.overrides.api, 'env');
  await until(
    async () =>
      (await serverWindow().webContents.executeJavaScript(
        'document.getElementById("override").hidden',
      )) === false,
    'server override notice',
  );
  const invalidRemote = await serverWindow().webContents.executeJavaScript(
    `window.provonLocal.remote.save({ workbenchUrl: 'http://staging.provon.test', apiUrl: '' })`,
  );
  assert.equal(invalidRemote.ok, false);
  assert.match(invalidRemote.error, /https/);
  const mainUrlBefore = mainWindow().webContents.getURL();
  const remoteFile = join(process.env.PROVON_DESKTOP_USER_DATA, 'remote.json');
  const savedRemote = await serverWindow().webContents.executeJavaScript(
    `window.provonLocal.remote.save({ workbenchUrl: 'https://staging.provon.test', apiUrl: 'https://api.staging.provon.test' })`,
  );
  assert.deepEqual(savedRemote, { ok: true, applied: false });
  assert.deepEqual(JSON.parse(await readFile(remoteFile, 'utf8')), {
    version: 1,
    workbenchUrl: 'https://staging.provon.test',
    apiUrl: 'https://api.staging.provon.test',
  });
  assert.equal(mainWindow().webContents.getURL(), mainUrlBefore);
  const resetRemote = await serverWindow().webContents.executeJavaScript(
    'window.provonLocal.remote.reset()',
  );
  assert.deepEqual(resetRemote, { ok: true, applied: false });
  assert.equal(existsSync(remoteFile), false);

  // Saved settings take effect once the environment override is absent: switch to
  // another Workbench origin, then restore the fixture through Reset to Default.
  const fixtureWorkbench = process.env.PROVON_DESKTOP_WORKBENCH_URL;
  const fixtureApi = process.env.PROVON_DESKTOP_API_URL;
  const altPages = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<!doctype html><title>Alternate server</title><p>Alternate server</p>');
  });
  altPages.listen(0, '127.0.0.1');
  await once(altPages, 'listening');
  const altWorkbench = `http://127.0.0.1:${altPages.address().port}`;
  delete process.env.PROVON_DESKTOP_WORKBENCH_URL;
  delete process.env.PROVON_DESKTOP_API_URL;
  await serverWindow().webContents.executeJavaScript(`(() => {
    document.getElementById('workbench').value = ${JSON.stringify(altWorkbench)};
    document.getElementById('api').value = ${JSON.stringify(fixtureApi)};
    document.getElementById('save').click();
  })()`);
  await until(() => serverWindow() === undefined, 'Server window closed after switch');
  await until(
    () => mainWindow()?.webContents.getTitle() === 'Alternate server',
    'alternate Workbench',
  );
  assert.ok(mainWindow().webContents.getURL().startsWith(altWorkbench));
  assert.equal(
    await mainWindow().webContents.executeJavaScript(
      'typeof window.provonDesktop.openAgentManager',
    ),
    'function',
  );
  assert.deepEqual(JSON.parse(await readFile(remoteFile, 'utf8')), {
    version: 1,
    workbenchUrl: altWorkbench,
    apiUrl: fixtureApi,
  });
  process.env.PROVON_DESKTOP_WORKBENCH_URL = fixtureWorkbench;
  process.env.PROVON_DESKTOP_API_URL = fixtureApi;
  workspaceMenu.submenu.items.find((item) => item.label === 'Change Server…').click();
  await until(
    () => serverWindow()?.webContents.getTitle() === 'Server · Provon',
    'Server window after switch',
  );
  await serverWindow().webContents.executeJavaScript('document.getElementById("reset").click()');
  await until(() => serverWindow() === undefined, 'Server window closed after reset');
  await until(
    () => mainWindow()?.webContents.getURL().startsWith(`${fixtureWorkbench}/login`),
    'fixture Workbench after reset',
  );
  assert.equal(existsSync(remoteFile), false);
  altPages.close();

  // 12. Closing the window keeps the app in the tray; a destroyed main window
  // is recreated on demand from the Workspace menu.
  mainWindow().close();
  assert.equal(mainWindow().isVisible(), false);
  mainWindow().destroy();
  assert.equal(mainWindow(), undefined);
  workspaceMenu.submenu.items.find((item) => item.label === 'Open Provon').click();
  await until(() => mainWindow()?.isVisible() === true, 'recreated main window');
  mainWindow().close();
  assert.equal(mainWindow().isVisible(), false);
  assert.ok(!existsSync(join(process.env.PROVON_DESKTOP_USER_DATA, 'data/meta.db')));
  pages.close();
  api.close();
  console.log(
    'PASS: desktop email sign-in, default-browser third-party sign-in with callback and loopback handoff, isolated renderer, Agents window with live project sync, per-agent connect/switch/disconnect, key reuse, sign-out cleanup, onboarding project resolution, PATH setup, server settings, tray lifecycle.',
  );
  app.quit();
}
