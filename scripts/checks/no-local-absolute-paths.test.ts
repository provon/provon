import { describe, expect, it } from 'vitest';
import { findLocalHomePathViolations } from './no-local-absolute-paths.js';

// Build forbidden literals at runtime so this test file itself does not contain
// a bare absolute developer-home path that the check would flag.
const home = 'home';
const user = 'client';
const realLinuxAbsolute = `/${home}/${user}/.claude/config.json`;
const realMacAbsolute = `/${'Users'}/test-user/projects/provon`; // /Users/test-user/projects/provon

function matches(source: string, file = 'packages/app/src/x.ts'): string[] {
  return findLocalHomePathViolations(source, file).map((v) => v.match);
}

describe('findLocalHomePathViolations', () => {
  it('ignores a home/client route segment inside a relative import', () => {
    const source = `import { resolveDashboardDefaultTimeRange } from '../src/workbench/product-modules/${home}/${user}/dashboard-default-time-range.js';`;
    expect(matches(source)).toEqual([]);
  });

  it('flags a real absolute /home/<user> developer path', () => {
    const source = `const dir = '${realLinuxAbsolute}';`;
    expect(matches(source)).toEqual([`/${home}/${user}`]);
  });

  it('flags a real absolute /Users/<user> developer path', () => {
    const source = `const root = resolve('${realMacAbsolute}');`;
    expect(matches(source)).toEqual([`/${'Users'}/test-user`]);
  });

  it('permits the reserved fixture home only inside test files', () => {
    const inTestFile = `const p = join(tmpdir(), '${realMacAbsolute}');`;
    expect(matches(inTestFile, 'packages/x/foo.test.ts')).toEqual([]);
    // Outside a test file the same fixture literal is still forbidden.
    expect(matches(inTestFile, 'packages/x/foo.ts')).toEqual([`/${'Users'}/test-user`]);
  });
});
