import { describe, expect, it } from 'vitest';
import { BUILTIN_LEXICON_TABLES, compileLexicon } from '../lexicon/index.js';
import { lexiconCueMatcher } from './cue-matcher.js';

const matcher = lexiconCueMatcher(compileLexicon(BUILTIN_LEXICON_TABLES));
const participants = ['WebSurfer', 'Coder'];

describe('lexiconCueMatcher.proseDelegationTarget', () => {
  it('returns the participant named by a leading vocative', () => {
    expect(
      matcher.proseDelegationTarget?.(
        'WebSurfer, please navigate to the booking page.',
        participants,
      ),
    ).toBe('WebSurfer');
  });

  it('returns a participant named inside a polite instruction', () => {
    expect(
      matcher.proseDelegationTarget?.(
        'Could you ask Coder to implement the fix now?',
        participants,
      ),
    ).toBe('Coder');
  });

  it('returns null for a retrospective summary that merely mentions an agent', () => {
    expect(
      matcher.proseDelegationTarget?.(
        'WebSurfer opened the page and the task is complete.',
        participants,
      ),
    ).toBeNull();
  });

  it('returns null when the named participant is not in the trace', () => {
    expect(
      matcher.proseDelegationTarget?.('Ghost, please navigate to the page.', participants),
    ).toBeNull();
  });
});
