import { describe, expect, it } from 'vitest';
import type { Metafile } from 'esbuild';
import {
  budgetByteLimit,
  findForbiddenInputs,
  globToRegExp,
  hasPositiveBudget,
  normalizeSource,
  parseRoot,
  workerCheckStatus,
} from './bundle-size-offline.js';

function metafileWithInputs(inputs: Record<string, number>): Metafile {
  return {
    inputs: Object.fromEntries(
      Object.keys(inputs).map((key) => [key, { bytes: inputs[key] ?? 0, imports: [] }]),
    ),
    outputs: {},
  };
}

describe('parseRoot positional --root overrides', () => {
  it('uses the supplied default when no flag is present', () => {
    expect(parseRoot([], '/workspace/default')).toBe('/workspace/default');
  });

  it('resolves a single --root value to an absolute path', () => {
    expect(parseRoot(['--root', '/workspace/other'], '/default')).toBe('/workspace/other');
  });

  it('keeps the last --root occurrence when the flag repeats (last wins)', () => {
    const root = parseRoot(
      ['--root', '/workspace/first', '--root', '/workspace/second'],
      '/default',
    );
    expect(root).toBe('/workspace/second');
  });

  it('throws when --root is missing its value', () => {
    expect(() => parseRoot(['--root'], '/default')).toThrow(
      '--root requires a repository directory',
    );
  });

  it('throws when the final repeated --root occurrence is missing its value', () => {
    expect(() => parseRoot(['--root', '/workspace/first', '--root'], '/default')).toThrow(
      '--root requires a repository directory',
    );
  });
});

describe('normalizeSource path normalization', () => {
  it('converts backslashes and strips the repository root prefix', () => {
    expect(normalizeSource('/repo/packages/api/src/x.ts', '/repo')).toBe('packages/api/src/x.ts');
  });

  it('strips webpack:// and leading parent-directory prefixes', () => {
    expect(normalizeSource('webpack://../packages/gateway/src/y.ts', '')).toBe(
      'packages/gateway/src/y.ts',
    );
  });

  it('leaves already-relative workspace paths untouched', () => {
    expect(normalizeSource('services/cloudflare/src/main.ts', '')).toBe(
      'services/cloudflare/src/main.ts',
    );
  });
});

describe('globToRegExp forbidden-input patterns', () => {
  it('matches one wildcard segment and anchors both ends', () => {
    const pattern = globToRegExp('packages/gateway/src/providers/*/adapter.ts');
    expect(pattern.test('packages/gateway/src/providers/openai/adapter.ts')).toBe(true);
    expect(pattern.test('packages/gateway/src/providers/openai/router.ts')).toBe(false);
  });

  it('escapes literal regex metacharacters such as dots', () => {
    const pattern = globToRegExp('packages/api/dist/diagnostics/services.js');
    expect(pattern.test('packages/api/dist/diagnostics/services.js')).toBe(true);
    expect(pattern.test('packages/api/dist/diagnostics/servicesXjs')).toBe(false);
  });
});

describe('findForbiddenInputs detection', () => {
  const root = '/repo';

  it('matches exact suffix entries from the release graph', () => {
    const metafile = metafileWithInputs({
      '/repo/packages/api/src/gateway/invoker.ts': 1,
      '/repo/packages/api/src/other.ts': 1,
    });
    const forbidden = findForbiddenInputs(
      { forbiddenInputs: ['packages/api/src/gateway/invoker.ts'] },
      metafile,
      root,
    );
    expect(forbidden).toEqual(['packages/api/src/gateway/invoker.ts']);
  });

  it('matches glob patterns and ignores unrelated inputs', () => {
    const metafile = metafileWithInputs({
      '/repo/packages/gateway/src/providers/openai/adapter.ts': 1,
      '/repo/packages/gateway/src/providers/openai/router.ts': 1,
    });
    const forbidden = findForbiddenInputs(
      { forbiddenInputPatterns: ['packages/gateway/src/providers/*/adapter.ts'] },
      metafile,
      root,
    );
    expect(forbidden).toEqual(['packages/gateway/src/providers/openai/adapter.ts']);
  });

  it('returns an empty list when there is no validation policy or no metafile', () => {
    expect(findForbiddenInputs(undefined, undefined, root)).toEqual([]);
    expect(findForbiddenInputs({}, metafileWithInputs({}), root)).toEqual([]);
  });

  it('returns matches in sorted order', () => {
    const metafile = metafileWithInputs({
      '/repo/zeta.ts': 1,
      '/repo/alpha.ts': 1,
      '/repo/middle.ts': 1,
    });
    const forbidden = findForbiddenInputs(
      { forbiddenInputs: ['zeta.ts', 'alpha.ts', 'middle.ts'] },
      metafile,
      root,
    );
    expect(forbidden).toEqual(['alpha.ts', 'middle.ts', 'zeta.ts']);
  });
});

describe('budget classification failure paths', () => {
  it('rejects undefined, empty, zero, negative and non-finite budgets', () => {
    expect(hasPositiveBudget(undefined)).toBe(false);
    expect(hasPositiveBudget({})).toBe(false);
    expect(hasPositiveBudget({ gzipKiB: 0 })).toBe(false);
    expect(hasPositiveBudget({ gzipKiB: -5 })).toBe(false);
    expect(hasPositiveBudget({ gzipKiB: Number.NaN })).toBe(false);
    expect(hasPositiveBudget({ gzipKiB: 123 })).toBe(true);
  });

  it('converts a positive KiB budget to bytes and returns null otherwise', () => {
    expect(budgetByteLimit({ gzipKiB: 200 })).toBe(200 * 1024);
    expect(budgetByteLimit(undefined)).toBeNull();
    expect(budgetByteLimit({})).toBeNull();
    expect(budgetByteLimit({ gzipKiB: 0 })).toBeNull();
  });
});

describe('workerCheckStatus status matrix', () => {
  it('is ok only when budget, platform ceiling and forbidden inputs are all clear', () => {
    expect(
      workerCheckStatus({
        hasBudget: true,
        overBudget: false,
        overPlatform: false,
        forbiddenCount: 0,
      }),
    ).toBe('ok');
  });

  it('is FAIL for every failure reason', () => {
    expect(
      workerCheckStatus({
        hasBudget: false,
        overBudget: false,
        overPlatform: false,
        forbiddenCount: 0,
      }),
    ).toBe('FAIL');
    expect(
      workerCheckStatus({
        hasBudget: true,
        overBudget: true,
        overPlatform: false,
        forbiddenCount: 0,
      }),
    ).toBe('FAIL');
    expect(
      workerCheckStatus({
        hasBudget: true,
        overBudget: false,
        overPlatform: true,
        forbiddenCount: 0,
      }),
    ).toBe('FAIL');
    expect(
      workerCheckStatus({
        hasBudget: true,
        overBudget: false,
        overPlatform: false,
        forbiddenCount: 1,
      }),
    ).toBe('FAIL');
  });
});
