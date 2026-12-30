import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';
import type { AuthStore } from '../auth-store.js';

const testAuthStore: AuthStore = {
  configPath: () => '/tmp/provon-test-config.json',
  read: async () => null,
  write: async () => '/tmp/provon-test-config.json',
  remove: async () => undefined,
};

function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  return JSON.parse(chunks.join('')) as T;
}

function recordRequests(
  requests: Request[],
  respond: (request: Request, body: unknown) => Response | Promise<Response>,
): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    const text = await request.clone().text();
    const body = text ? (JSON.parse(text) as unknown) : undefined;
    return respond(request, body);
  };
}

describe('provon check command', () => {
  it('prints the project check context for agent self-checks', async () => {
    const requests: Request[] = [];
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'check', 'context'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests(requests, () =>
          Response.json({
            rules: [{ key: 'file-naming', status: 'enabled' }],
            context:
              'Project check rules (apply the rules that fit your current task):\n- Code file naming',
            skill: '---\nname: provon-checks\n---\n# Project check rules',
          }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]!.url).pathname).toBe('/v1/projects/project_1/checks/context');
    const output = jsonOutput<{
      data: { format: string; text: string; rules: Array<{ key: string }> };
    }>(chunks).data;
    expect(output.format).toBe('context');
    expect(output.text).toContain('Project check rules');
    expect(output.rules).toEqual([{ key: 'file-naming', status: 'enabled' }]);
  });

  it('renders the skill document when requested', async () => {
    const chunks: string[] = [];
    const code = await runCli(
      ['--api-key', 'sk_cli', '--project', 'project_1', 'check', 'context', '--format', 'skill'],
      {
        env: {},
        authStore: testAuthStore,
        fetch: recordRequests([], () =>
          Response.json({ rules: [], context: null, skill: '---\nname: provon-checks\n---' }),
        ),
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      },
    );

    expect(code).toBe(0);
    expect(jsonOutput<{ data: { format: string; text: string } }>(chunks).data).toMatchObject({
      format: 'skill',
      text: '---\nname: provon-checks\n---',
    });
  });

  it('reads credentials from the task trace config for dispatched tasks', async () => {
    const requests: Request[] = [];
    const code = await runCli(['check', 'context'], {
      env: {
        PROVON_TASK_TRACE_CONFIG: JSON.stringify({
          project_id: 'project_task',
          api_key: 'sk_task',
          api_url: 'https://api.example.test',
          guard_fail_mode: 'open',
          memory_mode: 'inject',
        }),
      },
      authStore: testAuthStore,
      fetch: recordRequests(requests, () =>
        Response.json({ rules: [], context: null, skill: null }),
      ),
      stdout: () => undefined,
      stderr: () => undefined,
    });

    expect(code).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(
      'https://api.example.test/v1/projects/project_task/checks/context',
    );
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer sk_task');
  });
});
