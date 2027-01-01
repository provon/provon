import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENT_CATALOG, agentCatalogEntry } from '@provon/agent-catalog';
import {
  buildTaskPrompt,
  DISPATCHABLE_AGENTS,
  dispatchableAgent,
  dispatchableAgentIds,
  extractTaskQuestion,
} from './agents.js';

describe('dispatchable agent registry', () => {
  it('exposes the first-party headless adapters', () => {
    expect(dispatchableAgentIds()).toEqual(['claude-code', 'codex', 'pi', 'deepseek-harness']);
    expect(dispatchableAgent('codex')?.label).toBe('Codex');
    expect(dispatchableAgent('deepseek-harness')?.label).toBe('DeepSeek Harness');
    expect(dispatchableAgent('unknown')).toBeNull();
    expect(DISPATCHABLE_AGENTS.every((adapter) => adapter.fallbackModels.length > 0)).toBe(true);
  });

  it('derives every adapter from its catalog launch profile', () => {
    const launched = AGENT_CATALOG.filter((entry) => entry.launch !== null);
    expect(DISPATCHABLE_AGENTS.map((adapter) => adapter.id)).toEqual(
      launched.map((entry) => entry.id),
    );
    for (const adapter of DISPATCHABLE_AGENTS) {
      const entry = agentCatalogEntry(adapter.id)!;
      expect(entry.launch).not.toBeNull();
      expect(adapter.target).toBe(entry.target);
      expect(adapter.label).toBe(entry.label);
      expect(adapter.launch).toEqual(entry.launch);
      expect(adapter.fallbackModels).toEqual(
        entry.launch!.fallbackModels.map((model) => ({
          id: model.id,
          label: model.label,
          reasoning_efforts: [...model.reasoningEfforts],
        })),
      );
    }
    expect(dispatchableAgent('codex')?.fallbackModels).toEqual([
      { id: 'gpt-5.1-codex', label: 'GPT-5.1 Codex', reasoning_efforts: ['low', 'medium', 'high'] },
      {
        id: 'gpt-5.1-codex-mini',
        label: 'GPT-5.1 Codex Mini',
        reasoning_efforts: ['low', 'medium'],
      },
    ]);
  });

  it('resumes a session only when the launch profile declares it', () => {
    for (const adapter of DISPATCHABLE_AGENTS) {
      const invocation = adapter.buildInvocation({
        command: '/opt/agent',
        prompt: 'p',
        model: null,
        reasoningEffort: null,
        workspaceDir: '/tmp',
        resumeAgentSessionId: 'sess-1',
      });
      expect(invocation.args.includes('sess-1'), adapter.id).toBe(adapter.launch.resume);
    }
  });
});

describe('buildTaskPrompt', () => {
  it('prepends context references before the prompt', () => {
    const prompt = buildTaskPrompt({
      prompt: 'Fix the failing test',
      contextRefs: [
        { kind: 'session', id: 'sess-1', label: 'Login trace' },
        { kind: 'session', id: 'sess-2' },
      ],
    });
    expect(prompt).toContain('- session sess-1 (Login trace)');
    expect(prompt).toContain('- session sess-2');
    expect(prompt).toContain('Fix the failing test');
  });

  it('keeps the prompt and appends the portable question marker instruction', () => {
    const prompt = buildTaskPrompt({ prompt: 'Do it', contextRefs: [] });
    expect(prompt.startsWith('Do it\n\n')).toBe(true);
    expect(prompt).toContain('PROVON_QUESTION: <your one question>');
  });

  it('extracts the last marked question and ignores unmarked replies', () => {
    expect(extractTaskQuestion('All done.')).toBeNull();
    expect(extractTaskQuestion('Need input\nPROVON_QUESTION: Which timezone?')).toBe(
      'Which timezone?',
    );
    expect(
      extractTaskQuestion('PROVON_QUESTION: First?\nMore text\nPROVON_QUESTION: Second?'),
    ).toBe('Second?');
  });

  it('lists the bound working folders and marks the primary working directory', () => {
    const prompt = buildTaskPrompt({
      prompt: 'Do it',
      contextRefs: [],
      sourceFolders: [
        { path: '/workspace/project', primary: true },
        { path: '/workspace/dun-1', primary: false },
      ],
    });
    expect(prompt).toContain('Working folders on this computer:');
    expect(prompt).toContain('- /workspace/project (primary working directory)');
    expect(prompt).toContain('- /workspace/dun-1');
    expect(prompt).toContain('Do it');
  });

  it('names the runner-managed working folder when the task has no folders', () => {
    const prompt = buildTaskPrompt({
      prompt: 'Write a brief',
      contextRefs: [],
      sourceFolders: [],
      workingDir: '/runner/tasks/workspaces/attk_1',
    });
    expect(prompt).toContain('Working folder on this computer:');
    expect(prompt).toContain('- /runner/tasks/workspaces/attk_1 (task workspace)');
    expect(prompt).toContain('Write a brief');
  });

  it('lists local image attachments so the agent can open them', () => {
    const prompt = buildTaskPrompt({
      prompt: 'Fix the header',
      contextRefs: [],
      attachments: [
        {
          path: '/tmp/runner/tasks/attk_1.attachments/atca_1-shot.png',
          filename: 'shot.png',
        },
      ],
    });
    expect(prompt).toContain('Images attached to the task thread');
    expect(prompt).toContain('- /tmp/runner/tasks/attk_1.attachments/atca_1-shot.png (shot.png)');
    expect(prompt).toContain('Fix the header');
  });

  it('omits an empty prompt when a task only carries images', () => {
    const prompt = buildTaskPrompt({
      prompt: '',
      contextRefs: [],
      attachments: [{ path: '/tmp/a.png', filename: 'a.png' }],
    });
    expect(prompt).toContain('- /tmp/a.png (a.png)');
    expect(prompt.endsWith('\n')).toBe(false);
  });
});

describe('session resume', () => {
  it('continues the previous session in adapters whose headless CLI supports it', () => {
    const claude = dispatchableAgent('claude-code')!.buildInvocation({
      command: '/opt/claude',
      prompt: 'p',
      model: null,
      reasoningEffort: null,
      workspaceDir: '/tmp',
      resumeAgentSessionId: 'sess-1',
    });
    expect(claude.args[claude.args.indexOf('--resume') + 1]).toBe('sess-1');

    const dsh = dispatchableAgent('deepseek-harness')!.buildInvocation({
      command: '/opt/dsh',
      prompt: 'p',
      model: null,
      reasoningEffort: null,
      workspaceDir: '/tmp',
      resumeAgentSessionId: 'sess-2',
    });
    expect(dsh.args[dsh.args.indexOf('--session-id') + 1]).toBe('sess-2');

    const codex = dispatchableAgent('codex')!.buildInvocation({
      command: '/opt/codex',
      prompt: 'p',
      model: null,
      reasoningEffort: null,
      workspaceDir: '/tmp',
      resumeAgentSessionId: 'sess-3',
    });
    expect(codex.args).not.toContain('resume');
    expect(codex.args).not.toContain('sess-3');

    const pi = dispatchableAgent('pi')!.buildInvocation({
      command: '/opt/pi',
      prompt: 'p',
      model: null,
      reasoningEffort: null,
      workspaceDir: '/tmp',
      resumeAgentSessionId: 'sess-4',
    });
    expect(pi.args).toEqual(['-p', 'p', '--mode', 'json']);
  });
});

describe('agent invocations', () => {
  it('runs each agent with workspace-write access inside the task workspace', () => {
    const claude = dispatchableAgent('claude-code')!;
    const claudeArgs = claude.buildInvocation({
      command: '/opt/claude',
      prompt: 'p',
      model: 'sonnet',
      reasoningEffort: 'high',
      workspaceDir: '/tmp',
    });
    expect(claudeArgs.command).toBe('/opt/claude');
    expect(claudeArgs.args).toContain('--permission-mode');
    expect(claudeArgs.args[claudeArgs.args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(claudeArgs.args[claudeArgs.args.indexOf('--model') + 1]).toBe('sonnet');
    expect(claudeArgs.args[claudeArgs.args.indexOf('--effort') + 1]).toBe('high');

    const codex = dispatchableAgent('codex')!;
    const codexArgs = codex.buildInvocation({
      command: '/opt/codex',
      prompt: 'p',
      model: 'gpt-5.1-codex',
      reasoningEffort: 'high',
      workspaceDir: '/tmp',
    }).args;
    expect(codexArgs.slice(0, 2)).toEqual(['exec', '--json']);
    expect(codexArgs[codexArgs.indexOf('--sandbox') + 1]).toBe('workspace-write');
    expect(codexArgs).toContain('model_reasoning_effort=high');

    const dsh = dispatchableAgent('deepseek-harness')!;
    const dshInvocation = dsh.buildInvocation({
      command: '/Applications/DeepSeek Harness.app/Contents/Resources/runner/cli/bin/dsh',
      prompt: 'Run the tests',
      model: null,
      reasoningEffort: null,
      workspaceDir: '/tmp',
    });
    expect(dshInvocation.command).toBe(
      '/Applications/DeepSeek Harness.app/Contents/Resources/runner/cli/bin/dsh',
    );
    expect(dshInvocation.args).toEqual([
      '--profile',
      'headless',
      '--permission-mode',
      'workspace-write',
      '--json',
      'Run the tests',
    ]);

    const withPluginPatch = dsh.buildInvocation({
      command: '/opt/dsh',
      prompt: 'Run the tests',
      model: null,
      reasoningEffort: null,
      workspaceDir: '/tmp',
      provonPluginPatchPath: '/tmp/runner/provon-plugin-default-deepseek-harness.yml',
    });
    expect(withPluginPatch.args).toEqual([
      '--profile',
      'headless',
      '--patch',
      '/tmp/runner/provon-plugin-default-deepseek-harness.yml',
      '--permission-mode',
      'workspace-write',
      '--json',
      'Run the tests',
    ]);
    expect(
      dsh.provonPluginConfig?.({
        apiUrl: 'https://api.example.test',
        apiKey: 'sk_provon_secret',
      }),
    ).toBe(
      [
        '- id: provon',
        '  config:',
        '    apiOrigin: "https://api.example.test"',
        '    apiKey: "sk_provon_secret"',
        '    mode: protect',
        '    memoryMode: inject',
        '',
      ].join('\n'),
    );
  });

  it('gives dsh headless runs the refs stored in the user dsh credentials', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'provon-dsh-launch-'));
    try {
      fs.writeFileSync(
        path.join(home, '.credentials.yaml'),
        'version: 1\nrefs:\n  ARKCLI_CUSTOM_API_KEY: saved-key\n  OTHER_KEY: other-key\n',
        { mode: 0o600 },
      );
      const dsh = dispatchableAgent('deepseek-harness')!;
      const env = dsh.launchEnvironment?.({
        DSH_HOME: home,
        PATH: '/usr/bin',
        OTHER_KEY: 'exported',
      });
      expect(env?.ARKCLI_CUSTOM_API_KEY).toBe('saved-key');
      expect(env?.OTHER_KEY).toBe('exported');
      expect(env?.PATH).toBe('/usr/bin');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('additional launch arguments', () => {
  it('places structured additions before every adapter-owned invocation', () => {
    for (const adapter of DISPATCHABLE_AGENTS) {
      const invocation = adapter.buildInvocation({
        command: '/opt/agent',
        additionalArguments: ['--custom-option', 'custom-value'],
        prompt: 'task prompt',
        model: 'chosen-model',
        reasoningEffort: 'high',
        workspaceDir: '/tmp',
      });
      expect(invocation.args.slice(0, 2), adapter.id).toEqual(['--custom-option', 'custom-value']);
      expect(invocation.args, adapter.id).toContain('task prompt');
    }
  });

  it('rejects arguments reserved for adapter-owned behavior', () => {
    const claude = dispatchableAgent('claude-code')!;
    for (const args of [
      ['--model=other'],
      ['--effort', 'low'],
      ['--output-format', 'text'],
      ['--resume', 'other-session'],
      ['--permission-mode', 'bypassPermissions'],
      ['-p', 'other prompt'],
      ['-pother-prompt'],
    ]) {
      expect(() =>
        claude.buildInvocation({
          command: '/opt/claude',
          additionalArguments: args,
          prompt: 'task prompt',
          model: 'chosen-model',
          reasoningEffort: 'high',
          workspaceDir: '/tmp',
        }),
      ).toThrow('reserved by the runner');
    }
  });
});

describe('agent stream parsing', () => {
  it('parses Claude Code stream-json events', () => {
    const claude = dispatchableAgent('claude-code')!;
    expect(
      claude.parseLine(JSON.stringify({ type: 'system', session_id: 'sess-1' })),
    ).toMatchObject({ agentSessionId: 'sess-1', events: [] });
    const assistant = claude.parseLine(
      JSON.stringify({
        type: 'assistant',
        session_id: 'sess-1',
        message: {
          content: [
            { type: 'text', text: 'Looking at it' },
            { type: 'tool_use', id: 'toolu_1', name: 'bash', input: { command: 'ls' } },
          ],
        },
      }),
    );
    expect(assistant?.events.map((event) => event.kind)).toEqual(['text', 'tool_call']);
    expect(assistant?.events[1]?.payload).toEqual({
      call_id: 'toolu_1',
      name: 'bash',
      input: { command: 'ls' },
    });
    const toolResult = claude.parseLine(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              is_error: true,
              content: [{ type: 'text', text: 'boom' }],
            },
          ],
        },
      }),
    );
    expect(toolResult?.events[0]?.payload).toEqual({
      call_id: 'toolu_1',
      status: 'error',
      content: 'boom',
    });
    const result = claude.parseLine(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        result: 'Fixed',
        session_id: 'sess-1',
        is_error: false,
        usage: {
          input_tokens: 10,
          output_tokens: 2,
          cache_read_input_tokens: 7,
          cache_creation_input_tokens: 3,
        },
      }),
    );
    expect(result).toMatchObject({ finalText: 'Fixed', agentSessionId: 'sess-1' });
    expect(result?.events.map((event) => event.kind)).toEqual(['usage', 'result']);
    expect(result?.events[0]?.payload).toEqual({
      input_tokens: 10,
      output_tokens: 2,
      total_tokens: 22,
      cache_read_tokens: 7,
      cache_write_tokens: 3,
    });
    expect(claude.parseLine('not json')).toBeNull();
  });

  it('parses Codex exec --json events', () => {
    const codex = dispatchableAgent('codex')!;
    expect(
      codex.parseLine(JSON.stringify({ type: 'thread.started', thread_id: 't-1' })),
    ).toMatchObject({ agentSessionId: 't-1' });
    expect(
      codex.parseLine(
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'agent_message', text: 'Done' },
        }),
      ),
    ).toMatchObject({ finalText: 'Done', events: [{ kind: 'text', payload: { text: 'Done' } }] });
    expect(
      codex
        .parseLine(
          JSON.stringify({
            type: 'item.completed',
            item: {
              id: 'item_1',
              type: 'command_execution',
              command: 'pnpm test',
              aggregated_output: 'ok',
              exit_code: 0,
              status: 'completed',
            },
          }),
        )
        ?.events.map((event) => event.kind),
    ).toEqual(['tool_call', 'tool_result']);
    expect(
      codex.parseLine(
        JSON.stringify({
          type: 'item.completed',
          item: {
            id: 'item_1',
            type: 'command_execution',
            command: 'pnpm test',
            aggregated_output: 'failed',
            exit_code: 2,
            status: 'completed',
          },
        }),
      )?.events,
    ).toEqual([
      {
        kind: 'tool_call',
        payload: { call_id: 'item_1', name: 'command', input: { command: 'pnpm test' } },
      },
      {
        kind: 'tool_result',
        payload: { call_id: 'item_1', status: 'completed', content: 'failed', exit_code: 2 },
      },
    ]);
    expect(
      codex.parseLine(
        JSON.stringify({
          type: 'turn.completed',
          usage: { input_tokens: 30, cached_input_tokens: 20, output_tokens: 4 },
        }),
      )?.events[0],
    ).toMatchObject({
      kind: 'usage',
      payload: {
        input_tokens: 10,
        output_tokens: 4,
        total_tokens: 34,
        cache_read_tokens: 20,
      },
    });
    expect(codex.parseLine(JSON.stringify({ type: 'error', message: 'boom' }))).toMatchObject({
      error: 'boom',
    });
  });

  it('parses DeepSeek Harness headless json events', () => {
    const dsh = dispatchableAgent('deepseek-harness')!;
    expect(
      dsh.parseLine(JSON.stringify({ type: 'session', sessionId: 'session-1', cwd: '/tmp' })),
    ).toEqual({ events: [], agentSessionId: 'session-1' });
    expect(dsh.parseLine(JSON.stringify({ type: 'text', text: 'Running the tests' }))).toEqual({
      events: [{ kind: 'text', payload: { text: 'Running the tests' } }],
      finalText: 'Running the tests',
    });
    expect(
      dsh.parseLine(
        JSON.stringify({
          type: 'tool_call',
          callId: 'call_1',
          tool: 'bash',
          input: { command: 'pnpm test' },
        }),
      ),
    ).toEqual({
      events: [
        {
          kind: 'tool_call',
          payload: { call_id: 'call_1', name: 'bash', input: { command: 'pnpm test' } },
        },
      ],
    });
    expect(
      dsh.parseLine(
        JSON.stringify({
          type: 'tool_result',
          callId: 'call_1',
          status: 'completed',
          result: 'ok\n',
        }),
      ),
    ).toEqual({
      events: [
        {
          kind: 'tool_result',
          payload: { call_id: 'call_1', status: 'completed', content: 'ok\n' },
        },
      ],
    });
    expect(
      dsh.parseLine(
        JSON.stringify({
          type: 'status',
          phase: 'step_end',
          turn: 1,
          step: 1,
          usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 4 },
        }),
      )?.events[0],
    ).toEqual({
      kind: 'usage',
      payload: {
        input_tokens: 10,
        output_tokens: 2,
        total_tokens: 16,
        cache_read_tokens: 4,
      },
    });
    expect(
      dsh.parseLine(JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 })),
    ).toBeNull();
    expect(
      dsh.parseLine(
        JSON.stringify({
          type: 'final',
          sessionId: 'session-1',
          reason: { kind: 'completed' },
          text: 'All tests pass',
        }),
      ),
    ).toEqual({
      events: [
        { kind: 'result', payload: { text: 'All tests pass', agent_session_id: 'session-1' } },
      ],
      agentSessionId: 'session-1',
      finalText: 'All tests pass',
    });
    expect(
      dsh.parseLine(
        JSON.stringify({
          type: 'final',
          sessionId: 'session-1',
          reason: { kind: 'error', error: { message: 'provider failed' } },
          text: '',
        }),
      ),
    ).toMatchObject({ error: 'provider failed' });
    expect(
      dsh.parseLine(
        JSON.stringify({
          type: 'final',
          sessionId: 'session-1',
          reason: { kind: 'max-tokens' },
          text: 'partial answer',
        }),
      ),
    ).toMatchObject({
      error: 'The agent reached the output token limit.',
      finalText: 'partial answer',
    });
    expect(dsh.parseLine(JSON.stringify({ type: 'error', message: 'bad preset' }))).toMatchObject({
      error: 'bad preset',
    });
  });

  it('parses Pi json-mode session, message, and retry events', () => {
    const pi = dispatchableAgent('pi')!;
    expect(pi.parseLine(JSON.stringify({ type: 'session', version: 3, id: 'p-1' }))).toEqual({
      events: [],
      agentSessionId: 'p-1',
    });
    expect(
      pi.parseLine(
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [
              { type: 'thinking', thinking: 'Planning' },
              { type: 'text', text: 'Running ls' },
              { type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'ls' } },
            ],
            usage: { input: 10, output: 2 },
          },
        }),
      ),
    ).toMatchObject({
      finalText: 'Running ls',
      events: [
        { kind: 'thinking', payload: { text: 'Planning' } },
        { kind: 'text', payload: { text: 'Running ls' } },
        {
          kind: 'tool_call',
          payload: { call_id: 'c1', name: 'bash', input: { command: 'ls' } },
        },
        {
          kind: 'usage',
          payload: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
        },
      ],
    });
    expect(
      pi.parseLine(
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'toolResult',
            toolCallId: 'c1',
            toolName: 'bash',
            content: [{ type: 'text', text: 'a.txt' }],
            isError: false,
          },
        }),
      ),
    ).toEqual({
      events: [
        {
          kind: 'tool_result',
          payload: { call_id: 'c1', name: 'bash', status: 'completed', content: 'a.txt' },
        },
      ],
    });
    expect(
      pi.parseLine(
        JSON.stringify({
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: 'context length exceeded',
          },
        }),
      ),
    ).toMatchObject({ error: 'context length exceeded' });
    expect(
      pi.parseLine(
        JSON.stringify({ type: 'auto_retry_end', success: false, finalError: '401 invalid key' }),
      ),
    ).toMatchObject({ error: '401 invalid key' });
    expect(
      pi.parseLine(
        JSON.stringify({ type: 'message_end', message: { role: 'user', content: 'hi' } }),
      ),
    ).toBeNull();
  });
});
