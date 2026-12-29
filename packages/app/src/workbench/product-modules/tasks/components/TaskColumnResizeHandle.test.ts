import { readFileSync } from 'node:fs';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import TaskColumnResizeHandle from './TaskColumnResizeHandle.svelte';

describe('TaskColumnResizeHandle', () => {
  it('compiles without warnings', () => {
    const source = readFileSync(
      new URL('./TaskColumnResizeHandle.svelte', import.meta.url),
      'utf8',
    );
    for (const generate of ['client', 'server'] as const) {
      expect(
        compile(source, { filename: 'TaskColumnResizeHandle.svelte', generate }).warnings,
      ).toEqual([]);
    }
  });

  it('renders a labelled resize control', () => {
    const html = render(TaskColumnResizeHandle, {
      props: {
        width: 288,
        min: 200,
        max: 480,
        side: 'start',
        label: 'Resize task list',
        onResize: () => undefined,
        onCommit: () => undefined,
      },
    }).body;

    expect(html).toContain('<button');
    expect(html).toContain('aria-label="Resize task list"');
    expect(html).toContain('title="Resize task list"');
  });
});
