import { describe, expect, it } from 'vitest';
import {
  createSemanticPolicyDraft,
  duplicateSemanticPolicyIds,
  hasSemanticGuardrailConfig,
  hydrateSemanticPolicyDrafts,
  isSemanticPolicyComplete,
  serializeSemanticPolicyDrafts,
  splitCategories,
  togglePolicyDirection,
} from './semantic-guardrail-params';

describe('semantic guardrail policy drafts', () => {
  it('hydrates saved policies into structured drafts with defaults', () => {
    const drafts = hydrateSemanticPolicyDrafts([
      {
        id: 'leak',
        action: 'audit',
        model: 'm',
        policy: 'no leaks',
        directions: ['output'],
        categories: ['pii', 'secret'],
        onCheckerError: 'open',
      },
    ]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      id: 'leak',
      action: 'audit',
      model: 'm',
      policy: 'no leaks',
      directions: ['output'],
      categoriesText: 'pii, secret',
      onCheckerError: 'open',
    });
  });

  it('falls back to one blank draft for missing or malformed config', () => {
    const fromUndefined = hydrateSemanticPolicyDrafts(undefined);
    expect(fromUndefined).toHaveLength(1);
    expect(isSemanticPolicyComplete(fromUndefined[0]!)).toBe(false);
    expect(hydrateSemanticPolicyDrafts('nope')).toHaveLength(1);
    expect(hydrateSemanticPolicyDrafts([])).toHaveLength(1);
  });

  it('serializes drafts to the API payload, trimming and splitting categories', () => {
    const payload = serializeSemanticPolicyDrafts([
      createSemanticPolicyDraft({
        id: ' p1 ',
        action: 'audit',
        model: ' m ',
        policy: ' tone ',
        categoriesText: ' pii, ,secret ',
      }),
    ]);
    expect(payload[0]).toEqual({
      id: 'p1',
      action: 'audit',
      model: 'm',
      policy: 'tone',
      directions: ['input', 'output'],
      categories: ['pii', 'secret'],
      toolPatterns: [],
      onCheckerError: 'closed',
    });
    expect(splitCategories('a, b ,, c')).toEqual(['a', 'b', 'c']);
  });

  it('round-trips tool patterns between drafts and the API payload', () => {
    const payload = serializeSemanticPolicyDrafts([
      createSemanticPolicyDraft({
        id: 'p',
        policy: 'scope tool calls',
        toolPatternsText: ' Bash, Write,, Bash , mcp__* ',
      }),
    ]);
    expect(payload[0]?.toolPatterns).toEqual(['Bash', 'Write', 'mcp__*']);
    const [draft] = hydrateSemanticPolicyDrafts(payload);
    expect(draft?.toolPatternsText).toBe('Bash, Write, mcp__*');
    expect(serializeSemanticPolicyDrafts([draft!])[0]?.toolPatterns).toEqual([
      'Bash',
      'Write',
      'mcp__*',
    ]);
    expect(createSemanticPolicyDraft().toolPatternsText).toBe('');
  });

  it('keeps at least one direction when toggling', () => {
    const draft = createSemanticPolicyDraft({ directions: ['output'] });
    togglePolicyDirection(draft, 'output');
    expect(draft.directions).toEqual(['output']);
    togglePolicyDirection(draft, 'input');
    expect(draft.directions).toEqual(['output', 'input']);
    togglePolicyDirection(draft, 'output');
    expect(draft.directions).toEqual(['input']);
  });

  it('requires id and policy on at least one entry, defaulting the model', () => {
    expect(
      hasSemanticGuardrailConfig([
        createSemanticPolicyDraft({ id: 'p', model: 'm', policy: 'text' }),
      ]),
    ).toBe(true);
    expect(
      hasSemanticGuardrailConfig([
        createSemanticPolicyDraft({ id: 'p', model: '', policy: 'text' }),
      ]),
    ).toBe(true);
    expect(hasSemanticGuardrailConfig([createSemanticPolicyDraft({ id: 'p', policy: '' })])).toBe(
      false,
    );
    expect(hasSemanticGuardrailConfig([])).toBe(false);
  });

  it('hydrates an omitted model to Auto Router and keeps explicit models', () => {
    const [omitted, explicit] = hydrateSemanticPolicyDrafts([
      { id: 'p', action: 'block', policy: 'text' },
      { id: 'p2', action: 'block', model: 'subq/subq-snap-latest', policy: 'text' },
    ]);
    expect(omitted?.model).toBe('auto');
    expect(explicit?.model).toBe('subq/subq-snap-latest');
    expect(createSemanticPolicyDraft({ id: 'p3' }).model).toBe('auto');
  });

  it('flags duplicate non-empty ids', () => {
    const duplicates = duplicateSemanticPolicyIds([
      createSemanticPolicyDraft({ id: 'p1' }),
      createSemanticPolicyDraft({ id: 'p1' }),
      createSemanticPolicyDraft({ id: 'p2' }),
      createSemanticPolicyDraft({ id: '' }),
    ]);
    expect([...duplicates]).toEqual(['p1']);
  });
});
