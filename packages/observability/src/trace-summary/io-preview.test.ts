import { describe, expect, it } from 'vitest';
import { TRACE_IO_PREVIEW_MAX_CHARS, lastMeaningfulMessage, traceIoPreview } from './io-preview.js';

function userText(text: string) {
  return { role: 'user', content: text };
}

function assistantText(text: string) {
  return { role: 'assistant', content: text };
}

describe('lastMeaningfulMessage', () => {
  it('selects the newest user turn so a replayed history yields the current ask', () => {
    const text = lastMeaningfulMessage('user', [
      { role: 'system', content: 'You are a helpful assistant.' },
      userText('Summarize the billing module.'),
      assistantText('Here is the summary.'),
      userText('Now convert it to a weekly report.'),
    ]);

    expect(text).toBe('Now convert it to a weekly report.');
  });

  it('selects the terminal assistant answer', () => {
    const text = lastMeaningfulMessage('assistant', [
      assistantText('Let me check the logs.'),
      userText('Thanks.'),
      assistantText('D2 retention is 41.2%, down 3.1pt.'),
    ]);

    expect(text).toBe('D2 retention is 41.2%, down 3.1pt.');
  });

  it('skips injected context that arrives with a user role', () => {
    const text = lastMeaningfulMessage('user', [
      userText('Refactor the reconciliation job.'),
      userText('<environment_context>cwd=/srv/app</environment_context>'),
    ]);

    expect(text).toBe('Refactor the reconciliation job.');
  });

  it('skips a user message that only carries an Anthropic tool result', () => {
    const text = lastMeaningfulMessage('user', [
      userText('Check the deploy status.'),
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'call_1', content: '{"status":"ok"}' }],
      },
    ]);

    expect(text).toBe('Check the deploy status.');
  });

  it('keeps authored text that sits beside a tool result in one user message', () => {
    const text = lastMeaningfulMessage('user', [
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'call_1', content: '{"status":"ok"}' },
          { type: 'text', text: 'Deploy looks fine, ship it.' },
        ],
      },
    ]);

    expect(text).toBe('Deploy looks fine, ship it.');
  });

  it('skips an assistant message that only orchestrates tool calls', () => {
    const text = lastMeaningfulMessage('assistant', [
      assistantText('Running the analysis now.'),
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_2', name: 'query_metrics', input: {} }],
      },
    ]);

    expect(text).toBe('Running the analysis now.');
  });

  it('reads OTel GenAI parts that carry text under `content`', () => {
    const text = lastMeaningfulMessage('user', [
      { role: 'system', parts: [{ type: 'text', content: 'System instructions' }] },
      { role: 'user', parts: [{ type: 'text', content: 'Hello' }] },
    ]);

    expect(text).toBe('Hello');
  });

  it('collapses whitespace so a cell renders one line', () => {
    expect(lastMeaningfulMessage('user', [userText('line one\n\n   line two\t')])).toBe(
      'line one line two',
    );
  });

  it('excludes reasoning parts so the preview is the answer, not the deliberation', () => {
    const text = lastMeaningfulMessage('assistant', [
      {
        role: 'assistant',
        content: [
          {
            type: 'thinking',
            thinking:
              'The user said hi. I should respond and offer help. There is a lot of context about a project Provon, but the user just said hi.',
          },
          { type: 'text', text: 'Hi there! How can I help you with Provon today?' },
        ],
      },
    ]);

    expect(text).toBe('Hi there! How can I help you with Provon today?');
  });

  it('excludes a reasoning field that sits beside content on the message', () => {
    const text = lastMeaningfulMessage('assistant', [
      {
        role: 'assistant',
        content: [
          { reasoning_content: 'Let me work through the retry semantics step by step, carefully.' },
          { type: 'text', text: 'Retries are capped at three.' },
        ],
      },
    ]);

    expect(text).toBe('Retries are capped at three.');
  });

  it('returns null when an assistant message carries only reasoning', () => {
    expect(
      lastMeaningfulMessage('assistant', [
        { role: 'assistant', content: [{ type: 'reasoning', text: 'Still deciding.' }] },
      ]),
    ).toBeNull();
  });

  it('returns null when no message of that role carries text', () => {
    expect(lastMeaningfulMessage('user', [assistantText('Only an answer.')])).toBeNull();
    expect(lastMeaningfulMessage('user', 'not a message list')).toBeNull();
  });
});

describe('traceIoPreview', () => {
  it('prefers the first non-empty value in order', () => {
    const preview = traceIoPreview('user', [
      null,
      [],
      [userText('Structured message wins.')],
      'raw fallback',
    ]);

    expect(preview).toBe('Structured message wins.');
  });

  it('falls back to the longest readable leaf for a non-conforming payload', () => {
    const preview = traceIoPreview('user', [
      { request_id: 'req_1', approved: true, prompt: 'Explain the retry policy.' },
    ]);

    expect(preview).toBe('Explain the retry policy.');
  });

  it('falls back to a tool result when no authored turn survives', () => {
    const preview = traceIoPreview('user', [
      [
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'exit code 0' }],
        },
      ],
    ]);

    expect(preview).toBe('exit code 0');
  });

  it('skips reasoning when falling back to the longest payload leaf', () => {
    const preview = traceIoPreview('assistant', [
      {
        reasoning:
          'The user said hi. I should respond and offer help. There is a lot of context about a project Provon, but the user just said hi, so keep it short.',
        content: 'Hi there! How can I help you with Provon today?',
      },
    ]);

    expect(preview).toBe('Hi there! How can I help you with Provon today?');
  });

  it('returns null for withheld and absent content', () => {
    expect(traceIoPreview('user', [[userText('hi')]], { retained: false })).toBeNull();
    expect(traceIoPreview('user', [null, undefined, ''])).toBeNull();
  });

  it('clamps to the retention budget', () => {
    const long = 'y'.repeat(TRACE_IO_PREVIEW_MAX_CHARS + 500);
    expect(traceIoPreview('user', [long])).toHaveLength(TRACE_IO_PREVIEW_MAX_CHARS);
  });
});
