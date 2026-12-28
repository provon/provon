import { describe, expect, it } from 'vitest';
import { hashChecksId } from './derived.js';

/**
 * Fixed-vector tests for derived identities. The body is a JSON-encoded
 * FNV-1a 64 digest, so every frozen vector pins the new mixing contract.
 * Covers business prefixes, Unicode inputs, empty parts, ordering, and the
 * part-boundary guarantees.
 */
describe('hashChecksId fixed vectors', () => {
  const fixedCases: ReadonlyArray<readonly [string, readonly string[], string]> = [
    ['ckrl', ['proj-demo', 'builtin', 'runtime-reliability'], 'ckrl0mspkat8shkea'],
    ['cksg', ['conv-1', 'tool-result-misread', 'count_contradiction:differs'], 'cksg3piwt7gvwcval'],
    [
      'ckcq',
      ['conv-1', 'missing-step-omitted', 'missing_step_wording', 'evt-7', ''],
      'ckcq3aq1xsk9l6ye4',
    ],
    ['ckft', ['evt-42'], 'ckft0zkwylzdy9b5z'],
    [
      'ckob',
      ['conv-1', 'repetition-no-progress', 'repetition-no-progress:loop', 'event:evt-9'],
      'ckob0ieaweh0yhmta',
    ],
    [
      'ckcf',
      ['finding-cluster-v1', 'repetition-no-progress', 'repetition-no-progress:loop'],
      'ckcf2w4v2fuyy3qzb',
    ],
    ['ckfp', ['conv-1', 'finding-observation:fp'], 'ckfp1nqmoz6v1eov3'],
    ['ckfn', ['proj-1', 'finding-cluster:fp'], 'ckfn29nuyf9viyo6g'],
    ['ckrh', ['proj-1', 'find-1', '1735689600000'], 'ckrh0dpo8euwnuje8'],
    ['ckcr', ['proj-1', 'conv-1', 'analysis-rev-1', 'root-fp', 'sym-fp'], 'ckcr0d0zc5q2c33ad'],
    ['ckev', ['{"policyVersion":"cdp-v5"}'], 'ckev0zqat90bu6b9m'],
    ['cken', ['lexicon-fp', '{"settings":{}}'], 'cken0j0ei4aluv3ul'],
    ['ckrw', ['hash-1', 'default', 'provon-review-v6', 'review-v4'], 'ckrw1dog9jpv70tb9'],
    ['ckdy', ['conv-1', 'entry-2', 'unsupported-claim'], 'ckdy0pwlvpdl3j5zs'],
    ['ckrj', ['proj-1', 'conv-1', 'rev-1'], 'ckrj3qnbqxdj38aeh'],
    ['ckrc', ['proj-1', 'conv-1'], 'ckrc2xro5m5tkfzm6'],
    ['ckbj', ['bf-1', 'rev-2'], 'ckbj2cka30j5sux09'],
    ['ckbs', ['proj-1', 'check.backfill', 'bf-1'], 'ckbs27wyr4bkakjju'],
    ['ckbv', ['bf-1', '0', 'start', 'start'], 'ckbv2dc2qewxly7rf'],
    ['ckdb', ['proj-1', 'rule-1', 'backfill-request-1'], 'ckdb092kr8f0li2zc'],
    ['ckrv', ['snap-rev', 'ruleset-rev', 'cdp-v5'], 'ckrv15ig1coorcwmy'],
    ['ckrs', ['[{"id":"r1"}]'], 'ckrs08u12v7at2l9t'],
    ['ckac', ['conv-1', '1735689600000', 'trace-1'], 'ckac1o0ctaiblvkd9'],
    ['ckas', ['job-1', 'trace-1', '1'], 'ckas2bz31d1icuiu0'],
    ['ckat', ['rule-1', 'rule-2'], 'ckat17p0hhugkif0o'],
  ];

  it.each(fixedCases)('derived %s matches the frozen vector', (prefix, parts, expected) => {
    expect(hashChecksId(prefix, parts)).toBe(expected);
  });

  it('is deterministic and stable across repeated calls with identical input', () => {
    const parts = ['proj-1', 'conv-1', 'rev-1'];
    expect(hashChecksId('ckrj', parts)).toBe(hashChecksId('ckrj', parts));
  });
});

describe('Unicode inputs and part-boundary guarantees', () => {
  // A fixed real prefix is used; assertions pin the digest after offset 4.
  const P = 'cksg';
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
      expect(hashChecksId(P, parts)).toBe(`${P}${expected}`);
    },
  );

  it('part order matters: x,y differs from y,x', () => {
    expect(hashChecksId(P, ['x', 'y'])).toBe(`${P}1hsl79v16xpxi`);
    expect(hashChecksId(P, ['y', 'x'])).toBe(`${P}13sclrl287432`);
    expect(hashChecksId(P, ['x', 'y'])).not.toBe(hashChecksId(P, ['y', 'x']));
  });

  it('JSON encoding keeps a single part from colliding with multiple parts', () => {
    expect(hashChecksId(P, ['ab'])).not.toBe(hashChecksId(P, ['a', 'b']));
    expect(hashChecksId(P, ['aÿ', 'b'])).not.toBe(hashChecksId(P, ['a', 'ÿb']));
  });

  it('the presence of an empty part changes the identity', () => {
    expect(hashChecksId(P, ['a'])).toBe(`${P}0nml81ocbubk2`);
    expect(hashChecksId(P, ['a'])).not.toBe(hashChecksId(P, ['a', '']));
  });

  it('the digest is always 13 lowercase base-36 characters', () => {
    const id = hashChecksId('ckrl', ['proj-demo', 'builtin', 'runtime-reliability']);
    expect(id.slice(4)).toMatch(/^[0-9a-z]{13}$/);
  });
});
