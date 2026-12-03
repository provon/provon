import { describe, expect, it } from 'vitest';
import { hashDiagnosticsId } from './derived.js';

/**
 * Fixed-vector tests for derived identities. The body is a JSON-encoded
 * FNV-1a 64 digest, so every frozen vector pins the new mixing contract.
 * Covers business prefixes, Unicode inputs, empty parts, ordering, and the
 * part-boundary guarantees.
 */
describe('hashDiagnosticsId fixed vectors', () => {
  const fixedCases: ReadonlyArray<readonly [string, readonly string[], string]> = [
    ['dgrl', ['proj-demo', 'builtin', 'runtime-reliability'], 'dgrl0mspkat8shkea'],
    ['dgsg', ['conv-1', 'tool-result-misread', 'count_contradiction:differs'], 'dgsg3piwt7gvwcval'],
    [
      'dgcq',
      ['conv-1', 'missing-step-omitted', 'missing_step_wording', 'evt-7', ''],
      'dgcq3aq1xsk9l6ye4',
    ],
    ['dgft', ['evt-42'], 'dgft0zkwylzdy9b5z'],
    [
      'dgob',
      ['conv-1', 'repetition-no-progress', 'repetition-no-progress:loop', 'event:evt-9'],
      'dgob0ieaweh0yhmta',
    ],
    [
      'dgcf',
      ['finding-cluster-v1', 'repetition-no-progress', 'repetition-no-progress:loop'],
      'dgcf2w4v2fuyy3qzb',
    ],
    ['dgfp', ['conv-1', 'finding-observation:fp'], 'dgfp1nqmoz6v1eov3'],
    ['dgfn', ['proj-1', 'finding-cluster:fp'], 'dgfn29nuyf9viyo6g'],
    ['dgrh', ['proj-1', 'find-1', '1735689600000'], 'dgrh0dpo8euwnuje8'],
    ['dgcr', ['proj-1', 'conv-1', 'analysis-rev-1', 'root-fp', 'sym-fp'], 'dgcr0d0zc5q2c33ad'],
    ['dgev', ['{"policyVersion":"cdp-v5"}'], 'dgev0zqat90bu6b9m'],
    ['dgen', ['lexicon-fp', '{"settings":{}}'], 'dgen0j0ei4aluv3ul'],
    ['dgrw', ['hash-1', 'default', 'provon-review-v6', 'review-v4'], 'dgrw1dog9jpv70tb9'],
    ['dgdy', ['conv-1', 'entry-2', 'unsupported-claim'], 'dgdy0pwlvpdl3j5zs'],
    ['dgrj', ['proj-1', 'conv-1', 'rev-1'], 'dgrj3qnbqxdj38aeh'],
    ['dgrc', ['proj-1', 'conv-1'], 'dgrc2xro5m5tkfzm6'],
    ['dgbj', ['bf-1', 'rev-2'], 'dgbj2cka30j5sux09'],
    ['dgbs', ['proj-1', 'diagnostic.backfill', 'bf-1'], 'dgbs1jo1y6uw1bjyr'],
    ['dgbv', ['bf-1', '0', 'start', 'start'], 'dgbv2dc2qewxly7rf'],
    ['dgdb', ['proj-1', 'rule-1', 'backfill-request-1'], 'dgdb092kr8f0li2zc'],
    ['dgrv', ['snap-rev', 'ruleset-rev', 'cdp-v5'], 'dgrv15ig1coorcwmy'],
    ['dgrs', ['[{"id":"r1"}]'], 'dgrs08u12v7at2l9t'],
    ['dgac', ['conv-1', '1735689600000', 'trace-1'], 'dgac1o0ctaiblvkd9'],
    ['dgas', ['job-1', 'trace-1', '1'], 'dgas2bz31d1icuiu0'],
    ['dgat', ['rule-1', 'rule-2'], 'dgat17p0hhugkif0o'],
  ];

  it.each(fixedCases)('derived %s matches the frozen vector', (prefix, parts, expected) => {
    expect(hashDiagnosticsId(prefix, parts)).toBe(expected);
  });

  it('is deterministic and stable across repeated calls with identical input', () => {
    const parts = ['proj-1', 'conv-1', 'rev-1'];
    expect(hashDiagnosticsId('dgrj', parts)).toBe(hashDiagnosticsId('dgrj', parts));
  });
});

describe('Unicode inputs and part-boundary guarantees', () => {
  // A fixed real prefix is used; assertions pin the digest after offset 4.
  const P = 'dgsg';
  const unicodeCases: ReadonlyArray<readonly [readonly string[], string]> = [
    [['测试'], '2h3b5hjtwgywt'],
    [['café'], '1fsvd4vaklv0c'],
    [['デプロイ'], '1aevh27b3iqye'],
    [['안녕'], '344s2gstd8exq'],
    [['مرحبا'], '1892235wo4t95'],
    [['проверка'], '0i7l7jq1nzfzp'],
    [['😀'], '3mmch0jjdccz4'],
    [['a😀b'], '1kta5csvbszed'],
    [['ab'], '36u7uc7slptsy'],
    [['a', 'b'], '2noh55n6usgbs'],
    [['a', ''], '3qoc6kqeunuw8'],
    [['aÿ', 'b'], '0d2t5hl4zqhpf'],
    [['a', 'ÿb'], '2nfp27wquq1nh'],
    [[], '054uvgwr2ih7p'],
    [[''], '3mpitycgwc4c9'],
  ];

  it.each(unicodeCases)(
    'Unicode / empty-part case %j hits the frozen digest',
    (parts, expected) => {
      expect(hashDiagnosticsId(P, parts)).toBe(`${P}${expected}`);
    },
  );

  it('part order matters: x,y differs from y,x', () => {
    expect(hashDiagnosticsId(P, ['x', 'y'])).toBe(`${P}1hsl79v16xpxi`);
    expect(hashDiagnosticsId(P, ['y', 'x'])).toBe(`${P}13sclrl287432`);
    expect(hashDiagnosticsId(P, ['x', 'y'])).not.toBe(hashDiagnosticsId(P, ['y', 'x']));
  });

  it('JSON encoding keeps a single part from colliding with multiple parts', () => {
    expect(hashDiagnosticsId(P, ['ab'])).not.toBe(hashDiagnosticsId(P, ['a', 'b']));
    expect(hashDiagnosticsId(P, ['aÿ', 'b'])).not.toBe(hashDiagnosticsId(P, ['a', 'ÿb']));
  });

  it('the presence of an empty part changes the identity', () => {
    expect(hashDiagnosticsId(P, ['a'])).toBe(`${P}0nml81ocbubk2`);
    expect(hashDiagnosticsId(P, ['a'])).not.toBe(hashDiagnosticsId(P, ['a', '']));
  });

  it('the digest is always 13 lowercase base-36 characters', () => {
    const id = hashDiagnosticsId('dgrl', ['proj-demo', 'builtin', 'runtime-reliability']);
    expect(id.slice(4)).toMatch(/^[0-9a-z]{13}$/);
  });
});
