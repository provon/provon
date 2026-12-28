import { describe, expect, it } from 'vitest';
import { BUILTIN_LEXICON_TABLES, compileLexicon } from '../lexicon/index.js';
import { defaultToolBehavior } from './detector-environment.js';

const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES);
const behavior = defaultToolBehavior(lexicon);

describe('defaultToolBehavior — inert reasoning tools', () => {
  it('treats a reasoning tool as non-mutating', () => {
    expect(behavior.mutates?.('think')).toBe(false);
  });

  it('treats an empty reasoning-tool result as inert', () => {
    expect(behavior.emptyIsInert?.('think')).toBe(true);
  });

  it('still classifies a mutation tool name as mutating', () => {
    expect(behavior.mutates?.('create_file')).toBe(true);
  });

  it('still classifies a read-only query tool empty result as inert', () => {
    expect(behavior.emptyIsInert?.('search_records')).toBe(true);
  });
});
