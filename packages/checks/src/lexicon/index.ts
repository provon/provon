/**
 * Public entry for the configurable detector lexicon.
 *
 * Host composition roots use this to compile a project's vocabulary (locale
 * packs, added cues, disabled built-in cues) and inject it through a detector
 * environment. The domain detectors consume only the compiled output.
 */
export {
  compileLexicon,
  type CompiledCue,
  type CompiledLexicon,
  type LexiconLocale,
  type LexiconOverrides,
  type LexiconPattern,
  type LexiconTable,
  type LexiconTableKey,
} from './types.js';

export { BUILTIN_LEXICON_TABLES } from './defaults.js';

export { claimsPositiveOutcome, looksNegativeOutcome, reportsGoalFailure } from './outcome.js';
