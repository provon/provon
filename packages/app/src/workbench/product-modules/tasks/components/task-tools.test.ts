import { describe, expect, it } from 'vitest';
import {
  buildUnifiedHunks,
  classifyTool,
  deriveToolPresentation,
  diffHunkTotals,
  parseAnsiLines,
  parseUnifiedDiff,
  relativizeWorkspacePath,
} from './task-tools';

function ok(content: string): {
  content: string;
  isError: boolean;
} {
  return { content, isError: false };
}

describe('tool classification and paths', () => {
  it('maps agent tool names onto shared kinds', () => {
    expect(classifyTool('Bash')).toBe('bash');
    expect(classifyTool('command_execution')).toBe('bash');
    expect(classifyTool('Read')).toBe('read');
    expect(classifyTool('MultiEdit')).toBe('edit');
    expect(classifyTool('todo_write')).toBe('todo');
    expect(classifyTool('WebFetch')).toBe('webFetch');
    expect(classifyTool('something_custom')).toBe('other');
  });

  it('relativizes workspace-rooted paths', () => {
    expect(relativizeWorkspacePath('/tmp/work/src/app.ts', '/tmp/work')).toBe('src/app.ts');
    expect(relativizeWorkspacePath('/tmp/work', '/tmp/work')).toBe('.');
    expect(relativizeWorkspacePath('/etc/hosts', '/tmp/work')).toBe('/etc/hosts');
  });
});

describe('terminal tool cards', () => {
  it('parses the bash exit marker and keeps the output', () => {
    const { presentation } = deriveToolPresentation({
      name: 'bash',
      input: { description: 'Run tests', command: 'pnpm test' },
      output: ok('all good\n[exit code: 0]'),
      state: 'ok',
      cwd: '/tmp/work',
      previousTodos: null,
    });
    expect(presentation.title).toBe('Bash');
    expect(presentation.summary).toBe('Run tests');
    expect(presentation.exitLabel).toBeNull();
    expect(presentation.card).toMatchObject({
      kind: 'terminal',
      command: 'pnpm test',
      output: 'all good',
      exitCode: 0,
      running: false,
    });
  });

  it('surfaces a non-zero exit and running state', () => {
    const failed = deriveToolPresentation({
      name: 'Bash',
      input: { command: 'false' },
      output: ok('no\n[exit code: 2]'),
      state: 'ok',
      cwd: null,
      previousTodos: null,
    }).presentation;
    expect(failed.exitLabel).toBe('exit code 2');
    expect(failed.card).toMatchObject({ kind: 'terminal', exitCode: 2 });

    const running = deriveToolPresentation({
      name: 'bash',
      input: { command: 'sleep 1' },
      output: null,
      state: 'running',
      cwd: null,
      previousTodos: null,
    }).presentation;
    expect(running.card).toMatchObject({ kind: 'terminal', running: true, command: 'sleep 1' });
    expect(running.exitLabel).toBeNull();
  });

  it('reads a structured exit code from a tool result payload', () => {
    const presentation = deriveToolPresentation({
      name: 'command',
      input: { command: 'ls' },
      output: { content: 'nope', isError: false, exitCode: 1 },
      state: 'ok',
      cwd: null,
      previousTodos: null,
    }).presentation;
    expect(presentation.exitLabel).toBe('exit code 1');
    expect(presentation.card).toMatchObject({ kind: 'terminal', output: 'nope', exitCode: 1 });
  });
});

describe('diff tool cards', () => {
  it('derives a diff and totals from edit arguments', () => {
    const result = deriveToolPresentation({
      name: 'Edit',
      input: {
        file_path: '/tmp/work/src/app.ts',
        old_string: 'const a = 1;',
        new_string: 'const a = 2;',
      },
      output: ok('updated'),
      state: 'ok',
      cwd: '/tmp/work',
      previousTodos: null,
    });
    expect(result.presentation.summary).toBe('src/app.ts');
    expect(result.presentation.diffTotals).toEqual({ added: 1, removed: 1 });
    expect(result.presentation.card).toMatchObject({
      kind: 'diff',
      files: [{ path: 'src/app.ts', oldText: 'const a = 1;', newText: 'const a = 2;' }],
    });
  });

  it('falls back to input/output on failed edits and renders patches as text', () => {
    const failed = deriveToolPresentation({
      name: 'edit',
      input: { file_path: 'src/app.ts', old_string: 'a', new_string: 'b' },
      output: { content: 'old_string not found', isError: true },
      state: 'error',
      cwd: null,
      previousTodos: null,
    }).presentation;
    expect(failed.card.kind).toBe('io');
    expect(failed.errorSummary).toBe('old_string not found');

    const patch = deriveToolPresentation({
      name: 'apply_patch',
      input: { input: '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-a\n+b\n*** End Patch' },
      output: ok('done'),
      state: 'ok',
      cwd: '/tmp/work',
      previousTodos: null,
    }).presentation;
    expect(patch.summary).toBe('src/app.ts');
    expect(patch.card.kind).toBe('io');
  });
});

describe('read and search cards', () => {
  it('parses the DSH read envelope into numbered lines', () => {
    const content = [
      '<path>/tmp/work/a.txt</path>',
      '<type>file</type>',
      '<content>',
      '1: alpha',
      '2: beta',
      '',
      '(End of file - total 2 lines)',
      '</content>',
    ].join('\n');
    const { presentation } = deriveToolPresentation({
      name: 'read',
      input: { file_path: '/tmp/work/a.txt' },
      output: ok(content),
      state: 'ok',
      cwd: '/tmp/work',
      previousTodos: null,
    });
    expect(presentation.summary).toBe('a.txt');
    expect(presentation.card).toMatchObject({
      kind: 'read',
      label: 'a.txt',
      totalLines: 2,
      lines: [
        { number: 1, text: 'alpha' },
        { number: 2, text: 'beta' },
      ],
    });
  });

  it('parses DSH grep and colon-style results', () => {
    const dsh = deriveToolPresentation({
      name: 'grep',
      input: { pattern: 'TODO' },
      output: ok('Found 2 matches\n\nsrc/a.ts\nLine 3: // TODO one\nLine 9: // TODO two'),
      state: 'ok',
      cwd: '/tmp/work',
      previousTodos: null,
    }).presentation;
    expect(dsh.card).toMatchObject({
      kind: 'search',
      mode: 'matches',
      truncated: false,
      total: 2,
      files: [
        {
          path: 'src/a.ts',
          matches: [
            { lineNumber: 3, line: '// TODO one' },
            { lineNumber: 9, line: '// TODO two' },
          ],
        },
      ],
    });
    const colon = deriveToolPresentation({
      name: 'Grep',
      input: { pattern: 'TODO' },
      output: ok('src/b.ts:4: // TODO here'),
      state: 'ok',
      cwd: null,
      previousTodos: null,
    }).presentation;
    expect(colon.card).toMatchObject({
      kind: 'search',
      total: 1,
      files: [{ path: 'src/b.ts', matches: [{ lineNumber: 4, line: '// TODO here' }] }],
    });
  });

  it('parses glob paths and truncation footers', () => {
    const { presentation } = deriveToolPresentation({
      name: 'glob',
      input: { pattern: '**/*.ts' },
      output: ok('src/a.ts\nsrc/b.ts\n(Showing 2 of 9 paths)'),
      state: 'ok',
      cwd: null,
      previousTodos: null,
    });
    expect(presentation.card).toMatchObject({
      kind: 'search',
      mode: 'paths',
      paths: ['src/a.ts', 'src/b.ts'],
      truncated: true,
      total: 9,
    });
  });
});

describe('todo tool cards', () => {
  it('summarizes progress and diffs against the previous list', () => {
    const first = deriveToolPresentation({
      name: 'todo_write',
      input: {
        todos: [
          { content: 'Read docs', status: 'completed' },
          { content: 'Write fix', status: 'in_progress' },
          { content: 'Run tests', status: 'pending' },
        ],
      },
      output: ok('ok'),
      state: 'ok',
      cwd: null,
      previousTodos: null,
    });
    expect(first.presentation.summary).toBe('1/3 completed · Write fix');
    expect(first.todos).toHaveLength(3);
    expect(first.presentation.card).toMatchObject({
      kind: 'todo',
      details: { caption: 'Initial list' },
    });

    const second = deriveToolPresentation({
      name: 'todo_write',
      input: {
        todos: [
          { content: 'Read docs', status: 'completed' },
          { content: 'Write fix', status: 'completed' },
          { content: 'Run tests', status: 'in_progress' },
        ],
      },
      output: ok('ok'),
      state: 'ok',
      cwd: null,
      previousTodos: first.todos,
    });
    expect(second.presentation.summary).toBe('2/3 completed · Run tests');
    expect(second.presentation.summarySuffix).toBe('2 updated');
    expect(second.presentation.card).toMatchObject({
      kind: 'todo',
      details: {
        caption: 'Changes since the previous list',
        items: [
          { content: 'Write fix', change: 'updated', previousStatus: 'In progress' },
          { content: 'Run tests', change: 'updated', previousStatus: 'Pending' },
        ],
      },
    });
  });
});

describe('diff helpers and ANSI output', () => {
  it('builds unified hunks and parses git unified diffs', () => {
    const hunks = buildUnifiedHunks('a\nb\nc\n', 'a\nB\nc\n');
    expect(diffHunkTotals(hunks)).toEqual({ added: 1, removed: 1 });
    expect(hunks[0]).toMatchObject({ oldStart: 1, newStart: 1 });
    expect(hunks[0]?.lines.map((line) => line.kind)).toEqual(['context', 'del', 'add', 'context']);

    const parsed = parseUnifiedDiff(
      'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n same\n',
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.lines).toEqual([
      { kind: 'del', oldLine: 1, newLine: null, text: 'old' },
      { kind: 'add', oldLine: null, newLine: 1, text: 'new' },
      { kind: 'context', oldLine: 2, newLine: 2, text: 'same' },
    ]);
  });

  it('parses ANSI colors into styled spans', () => {
    const lines = parseAnsiLines('\u001b[31mfail\u001b[0m ok\nsecond\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual([
      { text: 'fail', className: 'ansi-fg-red' },
      { text: ' ok', className: null },
    ]);
    expect(lines[1]).toEqual([{ text: 'second', className: null }]);
  });
});
