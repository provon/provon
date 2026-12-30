import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PAGE_STACK_PATH = fileURLToPath(
  new URL('../../../../../../lib/components/shell/PageStack.svelte', import.meta.url),
);
const PROJECT_LAYOUT_PATH = fileURLToPath(new URL('./layout.svelte', import.meta.url));
const TASK_DETAIL_LOAD_PATH = fileURLToPath(
  new URL('../../../../tasks/routes/projects/[projectId]/tasks/[taskId]/page.ts', import.meta.url),
);

describe('project page overflow ownership', () => {
  it('keeps ordinary pages content-sized and lets dense views declare contained scroll', () => {
    const pageStack = readFileSync(PAGE_STACK_PATH, 'utf8');
    const projectLayout = readFileSync(PROJECT_LAYOUT_PATH, 'utf8');

    expect(pageStack).toContain("overflow?: 'page' | 'contained'");

    // The layout honors whatever the current page declares, defaulting to page
    // scroll. It must not hard-code route patterns from other product modules.
    expect(projectLayout).toContain('page.data.scrollMode');
    expect(projectLayout).toContain("?? 'page'");
    expect(projectLayout).not.toContain('containsTraceDetail');
    expect(projectLayout).not.toContain('containsFindingsConsole');
  });

  it('dense console views declare contained scroll from their own load', () => {
    const taskDetailLoad = readFileSync(TASK_DETAIL_LOAD_PATH, 'utf8');

    expect(taskDetailLoad, 'task detail should declare contained scroll').toContain(
      "scrollMode: 'contained' as const",
    );
  });
});
