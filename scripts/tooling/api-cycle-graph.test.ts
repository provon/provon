import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { classifySpecifiers, analyzeApiCycleGraph } from './api-cycle-graph.js';

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function writeFixtureFile(root: string, rel: string, contents: string): void {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, contents);
}

function makeRoot(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'api-cycle-graph-'));
  tempRoots.push(root);
  return root;
}

describe('classifySpecifiers', () => {
  it('routes value imports, re-exports and dynamic imports to runtime edges', () => {
    const c = './c.js';
    const d = './d.js';
    const classified = classifySpecifiers(
      [
        "import Stripe from 'stripe';",
        `export { value } from '${c}';`,
        `const mod = import('${d}');`,
      ].join('\n'),
    );
    expect(classified.runtime).toEqual(expect.arrayContaining(['stripe', './c.js', './d.js']));
    expect(classified.typeOnly).toEqual([]);
  });

  it('routes import type and export type statements to type-only edges', () => {
    const a = './a.js';
    const b = './b.js';
    const classified = classifySpecifiers(
      [`import type { A } from '${a}';`, `export type { B } from '${b}';`].join('\n'),
    );
    expect(classified.typeOnly).toEqual(expect.arrayContaining(['./a.js', './b.js']));
    expect(classified.runtime).toEqual([]);
  });

  it('keeps mixed statements with value specifiers on the runtime edge set', () => {
    const mixed = './mixed.js';
    const classified = classifySpecifiers(`import { type TypeOnly, value } from '${mixed}';`);
    expect(classified.runtime).toContain('./mixed.js');
    expect(classified.typeOnly).not.toContain('./mixed.js');
  });
});

const relSpec = (name: string) => `./${name}.js`;
const valueImport = (binding: string, spec: string, body: string) =>
  `import { ${binding} } from '${spec}';\n${body}\n`;
const typeImport = (typeName: string, spec: string, body: string) =>
  `import type { ${typeName} } from '${spec}';\n${body}\n`;

describe('analyzeApiCycleGraph', () => {
  it('fails a true runtime value-import cycle but never reports it as type-only', () => {
    const root = makeRoot();
    writeFixtureFile(root, 'mod/a.ts', valueImport('b', relSpec('b'), 'export const a = b;'));
    writeFixtureFile(root, 'mod/b.ts', valueImport('a', relSpec('a'), 'export const b = a;'));
    const report = analyzeApiCycleGraph(root);
    expect(report.runtimeFileCycles.length).toBeGreaterThan(0);
    expect(report.typeOnlyFileCycles).toEqual([]);
  });

  it('treats a pure type-only back-edge as non-blocking informational output', () => {
    const root = makeRoot();
    writeFixtureFile(
      root,
      'mod/a.ts',
      typeImport('BType', relSpec('b'), 'export interface AType { other: BType; }'),
    );
    writeFixtureFile(
      root,
      'mod/b.ts',
      typeImport('AType', relSpec('a'), 'export interface BType { other: AType; }'),
    );
    const report = analyzeApiCycleGraph(root);
    expect(report.runtimeFileCycles).toEqual([]);
    expect(report.typeOnlyFileCycles.length).toBeGreaterThan(0);
  });

  it('a one-directional runtime edge paired with a type-only back-edge forms no cycle in either graph', () => {
    const root = makeRoot();
    writeFixtureFile(
      root,
      'mod/a.ts',
      valueImport('bValue', relSpec('b'), 'export const aValue = bValue;'),
    );
    writeFixtureFile(
      root,
      'mod/b.ts',
      typeImport('AValue', relSpec('a'), 'export type BValue = AValue;'),
    );
    const report = analyzeApiCycleGraph(root);
    expect(report.runtimeFileCycles).toEqual([]);
    expect(report.typeOnlyFileCycles).toEqual([]);
  });

  it('a runtime cycle still masks the equivalent type-only cycle entry', () => {
    const root = makeRoot();
    writeFixtureFile(
      root,
      'mod/a.ts',
      [
        valueImport('bValue', relSpec('b'), ''),
        typeImport(
          'BType',
          relSpec('b'),
          'export const aValue = bValue; export type AType = BType;',
        ),
      ].join('\n'),
    );
    writeFixtureFile(
      root,
      'mod/b.ts',
      [
        valueImport('aValue', relSpec('a'), ''),
        typeImport(
          'AType',
          relSpec('a'),
          'export const bValue = aValue; export type BType = AType;',
        ),
      ].join('\n'),
    );
    const report = analyzeApiCycleGraph(root);
    expect(report.runtimeFileCycles.length).toBeGreaterThan(0);
    expect(report.typeOnlyFileCycles).toEqual([]);
  });

  it('ignores bare package specifiers and test files', () => {
    const root = makeRoot();
    writeFixtureFile(root, 'mod/a.ts', "import { x } from 'external-package';\nexport {};\n");
    writeFixtureFile(root, 'mod/a.test.ts', valueImport('a', relSpec('a'), 'export { a };'));
    const report = analyzeApiCycleGraph(root);
    expect(report.runtimeFileCycles).toEqual([]);
    expect(report.typeOnlyFileCycles).toEqual([]);
  });
});
