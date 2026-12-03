import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appCssPath = fileURLToPath(new URL('../src/lib/styles/app.css', import.meta.url));
const workbenchSourcePath = fileURLToPath(new URL('../src/workbench', import.meta.url));

describe('Workbench Tailwind sources', () => {
  it('only references source directories that exist', () => {
    const appCss = readFileSync(appCssPath, 'utf8');
    const sourcePaths = [...appCss.matchAll(/@source\s+['"]([^'"]+)['"]/g)].map(([, sourcePath]) =>
      resolve(dirname(appCssPath), sourcePath),
    );

    expect(sourcePaths).not.toHaveLength(0);
    expect(sourcePaths).toContain(workbenchSourcePath);
    expect(sourcePaths.filter((sourcePath) => !existsSync(sourcePath))).toEqual([]);
  });
});
