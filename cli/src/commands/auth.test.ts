import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';

function recordRequests(
  requests: Request[],
  respond: (request: Request) => Response | Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return respond(request);
  };
}

/** Join captured stdout chunks and parse the CLI JSON envelope. `JSON.parse`
 * yields `unknown`; each call site supplies its expected envelope type argument
 * and backs it with `toMatchObject`/equality assertions, so no `as unknown as`
 * or `never` cast masks a missing field. */
function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

describe('provon auth commands', () => {
  it('stores auth config and uses it for later trace queries', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-auth-'));
    const env = { PROVON_CONFIG_FILE: join(tempDir, 'config.json') };
    try {
      const loginChunks: string[] = [];
      const configCode = await runCli(['config', 'set', 'api-url', 'https://api.example.test'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(configCode).toBe(0);
      const loginCode = await runCli(
        ['auth', 'token', 'set', '--api-key', 'sk_saved_for_cli', '--project', 'project_1'],
        {
          env,
          stdout: (s) => loginChunks.push(s),
          stderr: () => undefined,
        },
      );
      expect(loginCode).toBe(0);
      expect(
        jsonOutput<{ data: { apiKey: string; projectId: string } }>(loginChunks).data,
      ).toMatchObject({
        apiKey: 'sk_s..._cli',
        projectId: 'project_1',
      });

      const requests: Request[] = [];
      const chunks: string[] = [];
      const code = await runCli(['traces', 'list'], {
        env,
        fetch: recordRequests(requests, () =>
          Response.json({
            traces: [{ trace_id: 'trace_from_profile' }],
            pagination: { limit: 20, nextCursor: null },
          }),
        ),
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(requests[0]?.url).toBe(
        'https://api.example.test/v1/projects/project_1/traces?limit=20&range=1h',
      );
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk_saved_for_cli');
      expect(jsonOutput<{ data: { traces: unknown } }>(chunks).data.traces).toEqual([
        { trace_id: 'trace_from_profile' },
      ]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('reports and removes the local auth profile', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-auth-'));
    const env = { PROVON_CONFIG_FILE: join(tempDir, 'config.json') };
    try {
      await runCli(['auth', 'token', 'set', '--api-key', 'sk_logout_test'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });

      const statusChunks: string[] = [];
      const statusCode = await runCli(['auth', 'status'], {
        env,
        stdout: (s) => statusChunks.push(s),
        stderr: () => undefined,
      });
      expect(statusCode).toBe(0);
      expect(
        jsonOutput<{ data: { authenticated: boolean; apiKey: string } }>(statusChunks).data,
      ).toMatchObject({
        authenticated: true,
        apiKey: 'sk_l...test',
      });

      const logoutChunks: string[] = [];
      const logoutCode = await runCli(['auth', 'logout'], {
        env,
        stdout: (s) => logoutChunks.push(s),
        stderr: () => undefined,
      });
      expect(logoutCode).toBe(0);
      expect(jsonOutput<{ data: { removed: boolean } }>(logoutChunks).data.removed).toBe(true);

      const errorChunks: string[] = [];
      const queryCode = await runCli(['traces', 'list'], {
        env,
        stdout: () => undefined,
        stderr: (s) => errorChunks.push(s),
      });
      expect(queryCode).toBe(3);
      expect(jsonOutput(errorChunks)).toMatchObject({
        ok: false,
        error: { code: 'auth.missing_credential' },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('completes PKCE browser login with a user credential and project context', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-auth-'));
    const env = { PROVON_CONFIG_FILE: join(tempDir, 'config.json') };
    const openedUrls: string[] = [];
    let codeChallenge = '';
    try {
      const configCode = await runCli(['config', 'set', 'api-url', 'https://api.example.test'], {
        env,
        stdout: () => undefined,
        stderr: () => undefined,
      });
      expect(configCode).toBe(0);
      const chunks: string[] = [];
      const code = await runCli(['auth', 'login', '--project', 'project_1'], {
        env,
        openUrl: async (url) => {
          openedUrls.push(url);
          const parsed = new URL(url);
          const redirectUri = parsed.searchParams.get('redirect_uri');
          const state = parsed.searchParams.get('state');
          codeChallenge = parsed.searchParams.get('code_challenge') ?? '';
          expect(parsed.pathname).toBe('/v1/auth/user-access/authorize');
          expect(parsed.searchParams.get('project_id')).toBe('project_1');
          expect(parsed.searchParams.get('client_id')).toBe('provon-cli');
          expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
          expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
          expect(state).toBeTruthy();
          const callback = new URL(redirectUri!);
          callback.searchParams.set('state', state!);
          callback.searchParams.set('code', 'uac_provon_browser_code');
          const response = await fetch(callback);
          expect(response.status).toBe(200);
        },
        fetch: async (input, init) => {
          const request = new Request(input, init);
          expect(new URL(request.url).pathname).toBe('/v1/auth/user-access/token');
          const form = await request.formData();
          const verifier = String(form.get('code_verifier'));
          expect(form.get('grant_type')).toBe('authorization_code');
          expect(form.get('client_id')).toBe('provon-cli');
          expect(form.get('code')).toBe('uac_provon_browser_code');
          expect(createHash('sha256').update(verifier).digest('base64url')).toBe(codeChallenge);
          return Response.json({
            token_type: 'Bearer',
            access_token: 'uat_provon_browser_login',
            expires_in: 900,
            refresh_token: 'urt_provon_browser_refresh',
            refresh_token_expires_in: 2_592_000,
            default_project_id: 'project_1',
          });
        },
        stdout: (s) => chunks.push(s),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(openedUrls).toHaveLength(1);
      expect(
        jsonOutput<{
          data: { credentialType: string; accessToken: string; projectId: string };
        }>(chunks).data,
      ).toMatchObject({
        credentialType: 'user_access',
        accessToken: 'uat_...ogin',
        projectId: 'project_1',
      });

      const statusChunks: string[] = [];
      const statusCode = await runCli(['auth', 'status'], {
        env,
        stdout: (s) => statusChunks.push(s),
        stderr: () => undefined,
      });
      expect(statusCode).toBe(0);
      expect(
        jsonOutput<{
          data: { authenticated: boolean; credentialType: string; accessToken: string };
        }>(statusChunks).data,
      ).toMatchObject({
        authenticated: true,
        credentialType: 'user_access',
        accessToken: 'uat_...ogin',
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('rotates an expired user access token before making API requests', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-refresh-'));
    const configPath = join(tempDir, 'config.json');
    const env = { PROVON_CONFIG_FILE: configPath };
    await writeFile(
      configPath,
      JSON.stringify({
        version: 3,
        activeProfile: 'default',
        profiles: {
          default: {
            apiUrl: 'https://api.example.test',
            projectId: 'project_1',
            credential: {
              type: 'user_access',
              accessToken: 'uat_provon_expired',
              accessTokenExpiresAt: Date.now() - 1,
              refreshToken: 'urt_provon_current',
              refreshTokenExpiresAt: Date.now() + 60_000,
            },
          },
        },
      }),
    );
    const requests: Request[] = [];
    try {
      const code = await runCli(['traces', 'list'], {
        env,
        fetch: async (input, init) => {
          const request = new Request(input, init);
          requests.push(request);
          if (new URL(request.url).pathname === '/v1/auth/user-access/token') {
            const form = await request.clone().formData();
            expect(form.get('grant_type')).toBe('refresh_token');
            expect(form.get('client_id')).toBe('provon-cli');
            expect(form.get('refresh_token')).toBe('urt_provon_current');
            return Response.json({
              token_type: 'Bearer',
              access_token: 'uat_provon_rotated',
              expires_in: 900,
              refresh_token: 'urt_provon_rotated',
              refresh_token_expires_in: 59,
            });
          }
          return Response.json({
            traces: [],
            pagination: { limit: 20, nextCursor: null },
          });
        },
        stdout: () => undefined,
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
        '/v1/auth/user-access/token',
        '/v1/projects/project_1/traces',
      ]);
      expect(requests[1]?.headers.get('authorization')).toBe('Bearer uat_provon_rotated');
      expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({
        profiles: {
          default: {
            credential: {
              type: 'user_access',
              accessToken: 'uat_provon_rotated',
              refreshToken: 'urt_provon_rotated',
            },
          },
        },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('uses the stored active profile and switches it with auth use', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-cli-profiles-'));
    const env = { PROVON_CONFIG_FILE: join(tempDir, 'config.json') };
    try {
      const setProfile = async (profile: string, apiKey: string, projectId: string) => {
        expect(
          await runCli(
            [
              'auth',
              'token',
              'set',
              '--profile',
              profile,
              '--api-key',
              apiKey,
              '--project',
              projectId,
            ],
            { env, stdout: () => undefined, stderr: () => undefined },
          ),
        ).toBe(0);
      };

      await setProfile('work', 'sk_work_key', 'project_work');
      await setProfile('other', 'sk_other_key', 'project_other');

      const requests: Request[] = [];
      const listTraces = () =>
        runCli(['traces', 'list'], {
          env,
          fetch: recordRequests(requests, () =>
            Response.json({ traces: [], pagination: { limit: 20, nextCursor: null } }),
          ),
          stdout: () => undefined,
          stderr: () => undefined,
        });

      // Creating the second profile made it active; a command without --profile
      // must use that stored active profile instead of falling back to "default".
      requests.length = 0;
      expect(await listTraces()).toBe(0);
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk_other_key');
      expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_other/traces');

      const useChunks: string[] = [];
      expect(
        await runCli(['auth', 'use', 'work'], {
          env,
          stdout: (s) => useChunks.push(s),
          stderr: () => undefined,
        }),
      ).toBe(0);
      expect(jsonOutput<{ data: { activeProfile: string } }>(useChunks).data.activeProfile).toBe(
        'work',
      );

      requests.length = 0;
      expect(await listTraces()).toBe(0);
      expect(requests[0]?.headers.get('authorization')).toBe('Bearer sk_work_key');

      const profilesChunks: string[] = [];
      expect(
        await runCli(['auth', 'profiles'], {
          env,
          stdout: (s) => profilesChunks.push(s),
          stderr: () => undefined,
        }),
      ).toBe(0);
      expect(
        jsonOutput<{
          data: { activeProfile: string; profiles: { name: string; active: boolean }[] };
        }>(profilesChunks).data,
      ).toMatchObject({
        activeProfile: 'work',
        profiles: [
          { name: 'other', active: false },
          { name: 'work', active: true },
        ],
      });

      const errorChunks: string[] = [];
      expect(
        await runCli(['auth', 'use', 'missing'], {
          env,
          stdout: () => undefined,
          stderr: (s) => errorChunks.push(s),
        }),
      ).toBe(6);
      expect(jsonOutput(errorChunks)).toMatchObject({
        ok: false,
        error: { code: 'auth.unknown_profile' },
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('returns a structured auth error when credentials are missing', async () => {
    const chunks: string[] = [];
    const code = await runCli(['traces', 'list'], {
      env: {},
      stdout: () => undefined,
      stderr: (s) => chunks.push(s),
    });

    expect(code).toBe(3);
    expect(jsonOutput(chunks)).toMatchObject({
      ok: false,
      error: {
        code: 'auth.missing_credential',
        retryable: false,
      },
    });
  });
});
