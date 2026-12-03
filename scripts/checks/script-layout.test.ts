import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateScriptLayout, type ScriptLayoutIssue } from './script-layout.js';

const fixtures: string[] = [];

function fixtureRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'provon-layout-'));
  mkdirSync(join(root, 'scripts/cloudflare'), { recursive: true });
  mkdirSync(join(root, 'scripts/release/lib'), { recursive: true });
  mkdirSync(join(root, 'scripts/release/templates/bin'), { recursive: true });
  mkdirSync(join(root, 'scripts/release/templates/install'), { recursive: true });
  mkdirSync(join(root, 'scripts/release/templates/install/launchd'), { recursive: true });
  fixtures.push(root);
  return root;
}

function writeFile(root: string, relativePath: string, contents = '// fixture\n'): void {
  writeFileSync(join(root, relativePath), contents);
}

function paths(issues: readonly ScriptLayoutIssue[]): string[] {
  return issues.map((issue) => issue.path);
}

afterEach(() => {
  for (const root of fixtures) rmSync(root, { recursive: true, force: true });
  fixtures.length = 0;
});

describe('script layout policy', () => {
  it('accepts TS source, JSON payloads, TS config and a directory test filter', () => {
    const root = fixtureRoot();
    writeFile(root, 'scripts/cloudflare/bundle-size-offline.ts');
    writeFile(root, 'scripts/release/graph.json', '{}');
    writeFile(root, 'scripts/vitest.config.ts');
    writeFile(
      root,
      'package.json',
      JSON.stringify({
        scripts: {
          tsEntry: 'tsx scripts/cloudflare/bundle-size-offline.ts',
          dataEntry: 'node scripts/release/graph.json',
          suiteFilter: 'vitest run --config scripts/vitest.config.ts scripts/release',
        },
      }),
    );

    const issues = evaluateScriptLayout(root);
    expect(paths(issues)).toEqual([]);
  });

  it('ignores extensionless release template shims and unit files', () => {
    const root = fixtureRoot();
    writeFile(root, 'scripts/release/templates/bin/provon');
    writeFile(root, 'scripts/release/templates/bin/provon-server.cmd');
    writeFile(root, 'scripts/release/templates/install/env');
    writeFile(root, 'scripts/release/templates/install/launchd/provon-server.plist');
    writeFile(root, 'package.json', JSON.stringify({ scripts: {} }));

    const issues = evaluateScriptLayout(root);
    expect(issues.every((issue) => !issue.path.includes('scripts/release/templates/'))).toBe(true);
  });

  it('rejects plain JavaScript source, its entry commands, unknown extensions and non-exact languages', () => {
    const root = fixtureRoot();
    mkdirSync(join(root, 'scripts/evaluations'), { recursive: true });
    writeFile(root, 'scripts/cloudflare/helper.mjs', 'export const x = 1;\n');
    writeFile(root, 'scripts/evaluations/legacy.cjs', 'module.exports = {};\n');
    writeFile(root, 'scripts/release/lib/old-wrapper.js', 'module.exports = {};\n');
    writeFile(root, 'scripts/release/lib/old-wrapper.d.mts', 'export declare const x: number;\n');
    writeFile(root, 'scripts/evaluations/scratch.rs', 'fn main() {}');
    writeFile(root, 'scripts/release/lib/unrelated-helper.py', 'print("nope")');
    writeFile(
      root,
      'package.json',
      JSON.stringify({
        scripts: {
          mjsEntry: 'node scripts/cloudflare/helper.mjs',
          cjsEntry: 'node scripts/evaluations/legacy.cjs',
          jsEntry: 'node scripts/release/lib/old-wrapper.js',
          weird: 'python3 scripts/evaluations/scratch.rs',
        },
      }),
    );

    const issues = evaluateScriptLayout(root);
    const extensions = issues.filter((issue) => issue.kind === 'extension');
    expect(extensions.some((issue) => issue.path.endsWith('helper.mjs'))).toBe(true);
    expect(extensions.some((issue) => issue.path.endsWith('legacy.cjs'))).toBe(true);
    expect(extensions.some((issue) => issue.path.endsWith('old-wrapper.js'))).toBe(true);
    expect(extensions.some((issue) => issue.path.endsWith('old-wrapper.d.mts'))).toBe(true);
    expect(extensions.some((issue) => issue.path.endsWith('scratch.rs'))).toBe(true);
    expect(extensions.some((issue) => issue.path.endsWith('unrelated-helper.py'))).toBe(true);

    const entries = issues.filter((issue) => issue.kind === 'script-entry');
    expect(entries.some((issue) => issue.path.endsWith('helper.mjs'))).toBe(true);
    expect(entries.some((issue) => issue.path.endsWith('legacy.cjs'))).toBe(true);
    expect(entries.some((issue) => issue.path.endsWith('old-wrapper.js'))).toBe(true);
    expect(entries.some((issue) => issue.path.endsWith('scratch.rs'))).toBe(true);
  });

  it('rejects missing script entries, unapproved directories and stray root files', () => {
    const root = fixtureRoot();
    mkdirSync(join(root, 'scripts/tools'), { recursive: true });
    writeFile(root, 'scripts/tools/notes.txt');
    writeFile(root, 'scripts/notes.txt');
    writeFile(root, 'scripts/cloudflare/bundle-size-offline.ts');
    writeFile(
      root,
      'package.json',
      JSON.stringify({
        scripts: {
          present: 'tsx scripts/cloudflare/bundle-size-offline.ts',
          missing: 'tsx scripts/cloudflare/does-not-exist.ts',
        },
      }),
    );

    const issues = evaluateScriptLayout(root);
    expect(
      issues.some((issue) => issue.kind === 'directory' && issue.path === 'scripts/tools/'),
    ).toBe(true);
    expect(
      issues.some((issue) => issue.kind === 'root-file' && issue.path === 'scripts/notes.txt'),
    ).toBe(true);
    expect(
      issues.some((issue) => issue.kind === 'extension' && issue.path.endsWith('tools/notes.txt')),
    ).toBe(true);
    expect(issues.some((issue) => issue.path.endsWith('does-not-exist.ts'))).toBe(true);
  });
});
