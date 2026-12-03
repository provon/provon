import { describe, expect, it } from 'vitest';
import {
  isTestSource,
  sourceImportSpecifiers,
  testSourceImportViolations,
} from './test-boundaries.js';

describe('isTestSource', () => {
  it.each([
    'packages/example/src/widget.test.ts',
    'packages/example/src/widget.spec.ts',
    'packages/example/src/widget.test.tsx',
    'packages/example/src/views/__tests__/example.ts',
    'packages/example/src/__mocks__/signal-reviewer.ts',
    'packages/example/src/detectors/__fixtures__/trajectory.ts',
    'packages/example/test/integration/detector-integration.test.ts',
    'services/example/src/test/setup.ts',
  ])('recognizes %s', (location) => {
    expect(isTestSource(location)).toBe(true);
  });

  it.each([
    'packages/example/src/trace/store.ts',
    'packages/example/src/fixtures-service.ts',
    'packages/example/src/providers/translator.ts',
    'packages/example/src/fixtures.ts',
    'packages/example/src/adapters/fixture-loader.ts',
    // Legacy support names are deliberately no longer classified.
    'packages/example/src/widget.test-harness.ts',
    'packages/example/src/widget.test-fakes.ts',
    'packages/example/src/widget.test-helpers.ts',
    'packages/example/src/sample.fixtures.ts',
    'packages/example/src/sample.fixture.ts',
    'packages/example/src/tests/legacy.ts',
    'packages/example/src/test-utils/helpers.ts',
    'packages/example/src/fixtures/sample.ts',
  ])('does not classify production source %s as a test', (location) => {
    expect(isTestSource(location)).toBe(false);
  });
});

describe('sourceImportSpecifiers', () => {
  it('reads all literal import forms without interpreting comments and template strings', () => {
    const contents = `
      import { helper } from './store.test.js';
      export { helper } from './exported.test.js';
      import './side-effect.test.js';
      const lazy = import('./lazy.test.js');
      const required = require('./required.test.js');
      type Shape = import('./shape.spec.js').Shape;
      import assigned = require('./assigned.test.js');
      // import './comment.test.js';
      const template = \`import './template.test.js';\`;
    `;
    expect(sourceImportSpecifiers('example.ts', contents)).toEqual([
      './store.test.js',
      './exported.test.js',
      './side-effect.test.js',
      './lazy.test.js',
      './required.test.js',
      './shape.spec.js',
      './assigned.test.js',
    ]);
  });
});

describe('testSourceImportViolations', () => {
  it('allows relative samples in development-only Workbench routes, not production routes', () => {
    const contents = "import { sample } from '../../../../__fixtures__/charts';";
    expect(
      testSourceImportViolations(
        'packages/app/src/workbench/product-modules/dashboard/routes/(dev)/fixtures/charts/page.ts',
        contents,
      ),
    ).toEqual([]);
    expect(
      testSourceImportViolations(
        'packages/app/src/workbench/product-modules/dashboard/routes/fixtures/charts/page.ts',
        contents,
      ),
    ).toHaveLength(1);
    expect(
      testSourceImportViolations(
        'packages/app/src/workbench/product-modules/dashboard/routes/(dev)/fixtures/charts/page.ts',
        "import { sample } from '@provon/app/src/__fixtures__/charts';",
      ),
    ).toHaveLength(1);
  });

  it.each([
    "import { helper } from './store.test.js';",
    "export { helper } from './store.test.js';",
    "import './store.test.js';",
    "const helper = import('./store.test.js');",
    "const helper = require('./store.test.js');",
    "import type { Helper } from './store.test.js';",
    "import { helper } from '../../example/src/sample.spec.js';",
    "import { helper } from '@provon/example/sample.test';",
  ])('rejects production test-source reference %s', (contents) => {
    expect(testSourceImportViolations('packages/example/src/routes.ts', contents)).toHaveLength(1);
  });

  it('resolves relative specifiers against the importer directory', () => {
    // A sibling inside __fixtures__ reaches a test-only target from production.
    expect(
      testSourceImportViolations(
        'packages/example/src/routes.ts',
        "import { sample } from './__fixtures__/sample.js';",
      ),
    ).toHaveLength(1);
    // A fixture module importing its own sibling stays within test-only code.
    expect(
      testSourceImportViolations(
        'packages/example/src/__fixtures__/sample.ts',
        "import { view } from './view.js';",
      ),
    ).toEqual([]);
    // Climbing out of a fixture directory reaches production code and is allowed.
    expect(
      testSourceImportViolations(
        'packages/example/src/__fixtures__/sample.ts',
        "import { store } from '../../src/store.js';",
      ),
    ).toEqual([]);
  });

  it('allows explicit relative source reuse by a test file', () => {
    const contents = "import { helper } from '../../example/src/sample.spec.js';";
    expect(testSourceImportViolations('packages/example/src/routes.test.ts', contents)).toEqual([]);
  });

  it('rejects reaching a mock directory from production tooling', () => {
    expect(
      testSourceImportViolations(
        'scripts/evaluations/diagnosis.ts',
        "import { reviewer } from '../../packages/example/src/__mocks__/signal-reviewer.js';",
      ),
    ).toHaveLength(1);
  });

  it('rejects test sources accessed through package exports even inside a test file', () => {
    expect(
      testSourceImportViolations(
        'packages/example/src/routes.test.ts',
        "import { helper } from '@provon/example/connector.test';",
      ),
    ).toHaveLength(1);
  });

  it('does not forbid production modules or parse a comment as an import', () => {
    expect(
      testSourceImportViolations(
        'packages/example/src/routes.ts',
        `
      import { TraceStore } from '@provon/observability/trace/store';
      // import { helper } from './store.test.js';
    `,
      ),
    ).toEqual([]);
  });
});
