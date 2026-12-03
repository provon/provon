import type { CompiledLexicon } from '../lexicon/types.js';
import { alternationSource } from './util.js';
import type { FactVocabulary } from './types.js';

export function compileVocabulary(lexicon: CompiledLexicon): FactVocabulary {
  const noun = alternationSource(lexicon, 'countNoun');
  const trailing = alternationSource(lexicon, 'countClaimTrailingCue');
  const verb = alternationSource(lexicon, 'countClaimVerb');
  const availabilityAdjective = alternationSource(lexicon, 'entityAvailabilityAdjective');
  return {
    // "0 results for X", "5 records found" — count + noun (+ optional subject),
    // closed by a punctuation or a legitimate trailing cue.
    textualCountRe: new RegExp(
      `\\b(\\d{1,6})\\s+(${noun})\\b(?:\\s+for\\s+([a-z][a-z0-9 _-]{0,40}?))?(?=[.,;:!?]|$|\\s+(?:${trailing}))`,
      'gi',
    ),
    // "there are N <subject>", "found N <subject>". An optional availability
    // adjective (lexicon-bound) may precede the subject.
    countClaimRe: new RegExp(
      `\\b(?:${verb})\\s+(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\d+)\\s+((?:${availabilityAdjective}\\s+)?[a-z][a-z -]{1,40})`,
      'i',
    ),
    availabilityFields: lexicon.cues('entityAvailabilityField').map((cue) => cue.pattern.source),
    availabilityAdjectiveRe: new RegExp(`\\b(?:${availabilityAdjective})\\b`, 'i'),
    referenceRoleRe: new RegExp(
      `\\b(?:${alternationSource(lexicon, 'referenceRoleWord')})\\b`,
      'i',
    ),
    statePreconditionRes: lexicon
      .cues('statePreconditionTemplate')
      .map((cue) => new RegExp(cue.pattern.source, 'i')),
  };
}
