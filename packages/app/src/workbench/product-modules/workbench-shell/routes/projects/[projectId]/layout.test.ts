import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PAGE_STACK_PATH = fileURLToPath(
  new URL('../../../../../../lib/components/shell/PageStack.svelte', import.meta.url),
);
const PROJECT_LAYOUT_PATH = fileURLToPath(new URL('./layout.svelte', import.meta.url));
const TRACE_DETAIL_LOAD_PATH = fileURLToPath(
  new URL('../../../../observability/client/load-trace-detail-page.ts', import.meta.url),
);
const FINDINGS_PAGE_LOAD_PATH = fileURLToPath(
  new URL('../../../../findings/routes/projects/[projectId]/findings/page.ts', import.meta.url),
);
const TRACE_LIST_LOAD_PATH = fileURLToPath(
  new URL(
    '../../../../observability/routes/projects/[projectId]/sessions/page.ts',
    import.meta.url,
  ),
);
const USER_DETAIL_LOAD_PATH = fileURLToPath(
  new URL(
    '../../../../observability/routes/projects/[projectId]/users/[id]/page.ts',
    import.meta.url,
  ),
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
    const traceDetailLoad = readFileSync(TRACE_DETAIL_LOAD_PATH, 'utf8');
    const traceListLoad = readFileSync(TRACE_LIST_LOAD_PATH, 'utf8');
    const findingsLoad = readFileSync(FINDINGS_PAGE_LOAD_PATH, 'utf8');
    const userDetailLoad = readFileSync(USER_DETAIL_LOAD_PATH, 'utf8');

    for (const [name, source] of [
      ['trace detail', traceDetailLoad],
      ['trace list', traceListLoad],
      ['findings console', findingsLoad],
      ['user detail', userDetailLoad],
    ] as const) {
      expect(source, `${name} should declare contained scroll`).toContain(
        "scrollMode: 'contained' as const",
      );
    }
  });
});
