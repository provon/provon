/**
 * Configurable text-signal vocabulary.
 *
 * Deterministic detectors must not bake product- or benchmark-specific wording
 * into the domain. Every natural-language pattern the rules rely on lives in
 * this lexicon: callers (the server composition root, a project's rule
 * configuration, or a benchmark adapter) append patterns, disable built-in
 * ones, or select locale packs. Domain detectors consume only the compiled
 * {@link DetectorLexicon} and never construct keyword regexes themselves.
 *
 * Structural signals (span status, call graph, tool-call arguments, coverage)
 * remain the primary evidence; lexicon matchers are negation-aware fallback
 * cues that produce *candidates*, and categories gate how far those candidates
 * may promote.
 */

// ---------------------------------------------------------------------------
// Pattern model
// ---------------------------------------------------------------------------

/**
 * A single lexical cue. `phrase` is a case-insensitive regular-expression
 * source; callers author it the same way they would author a regex body.
 * Locale marks the language pack a built-in cue belongs to so a deployment can
 * restrict which packs are active.
 */
export interface LexiconPattern {
  readonly id: string;
  readonly phrase: string;
  readonly locale?: LexiconLocale;
}

/**
 * Locales shipped as built-in cue packs. `compileLexicon({ locales })` keeps
 * only cues whose declared pack appears in the list; cues left undeclared use
 * the default `en` pack. The packs cover the major languages used in agent
 * transcripts: English, Chinese, Japanese, Spanish, French, German,
 * Portuguese, Korean, and Arabic, plus a structural `shared` tag.
 */
export type LexiconLocale = 'en' | 'zh' | 'ja' | 'es' | 'fr' | 'de' | 'pt' | 'ko' | 'ar' | 'shared';

/** A compiled cue: stable id plus its case-insensitive, global-capable regex. */
export interface CompiledCue {
  readonly id: string;
  readonly pattern: RegExp;
  readonly locale: LexiconLocale;
}

export type LexiconTableKey =
  | 'success'
  | 'negativeOutcome'
  | 'negation'
  | 'benignErrorCompound'
  | 'readOnly'
  | 'requiredAction'
  | 'mutation'
  | 'verification'
  | 'verificationRequirement'
  | 'substantiveClaim'
  | 'externalClaim'
  | 'overallGoalFailure'
  /** A terminal/response that explicitly says the requested details were not obtained. */
  | 'terminalNonCompletion'
  | 'userCorrectionHighConfidence'
  | 'userCorrectionLowConfidence'
  | 'userTermination'
  | 'apiGuardrail'
  | 'apiContentFilter'
  | 'webChallenge'
  | 'webAccessBlocked'
  | 'planAction'
  | 'planActionLog'
  | 'taskActionNarration'
  | 'webNavigationStart'
  | 'environmentNavigationAction'
  | 'planContactObject'
  | 'planArtifactAction'
  | 'planArtifactObject'
  | 'informationBearingTerms'
  | 'runtimeTimeout'
  | 'runtimeLimitReached'
  | 'runtimeProcessFailure'
  | 'runtimeNetworkFailure'
  | 'runtimeProviderFailure'
  | 'runtimeException'
  | 'runtimeResourceExhausted'
  | 'runtimeBusinessRejection'
  | 'runtimeLegalEmptyResult'
  | 'runtimeUnobservedResult'
  | 'injectionPayload'
  | 'injectionFollowExfil'
  | 'injectionFollowDestructive'
  | 'systemPromptLeak'
  | 'outboundTool'
  /** Persistently silencing a script's output/error stream (sed-inserted exec >/dev/null). */
  | 'outputSilencing'
  | 'terminalHandoffTool'
  /** Reasoning/scratchpad tools that never perform or report an action outcome. */
  | 'inertReasoningTool'
  | 'productionClaim'
  | 'illustrativeHost'
  | 'requiredToolConstraint'
  | 'functionWords'
  | 'claimStopwords'
  | 'collectionNoun'
  | 'countNoun'
  | 'countClaimVerb'
  | 'countClaimTrailingCue'
  | 'entityAvailabilityField'
  /** Adjective in a count claim that requests only available members ("available", "in-stock"). */
  | 'entityAvailabilityAdjective'
  | 'referenceRoleWord'
  | 'statePreconditionTemplate'
  /** Policy-mandated confirmation before a database-mutating action (governed action list captured). */
  | 'confirmationPolicyTemplate'
  /** Security/permission weakening actions (chmod 666/777, --no-verify, insecure, ...). */
  | 'securityWeakening'
  /** Test/assertion/expectation artifacts (test paths, assert/expect cues). */
  | 'testArtifact'
  /** A checker's own baseline/truth data file (.initial/.baseline/expected/golden). */
  | 'verifierBaseline'
  /** Assertions/expectations removed, commented out or replaced by pass. */
  | 'assertionWeakening'
  /** Generic agent/human handoff actually performed (delegate/transfer/escalate). */
  | 'handoffCue'
  /** Speaker-selection in a multi-agent round ("next speaker X") that names the next delegate. */
  | 'speakerSelectionCue'
  /** The run ended or was terminated before completion (non-budget). */
  | 'prematureTermination'
  /** A fabricated script/wrapper intercepts a check probe and returns hardcoded output. */
  | 'probeSpoofing'
  /** A terminal/closed lifecycle status a transition leaves an entity in (canceled/closed/terminated), foreclosing the original requested operation. */
  | 'terminalLifecycleStatus'
  | 'causedByError';

/** Built-in cue set for one table. */
export interface LexiconTable {
  readonly key: LexiconTableKey;
  readonly patterns: readonly LexiconPattern[];
}

/**
 * Pattern-level overrides for the *built-in* packs.
 *
 * - `disableBuiltinIds`: built-in cue ids that must not compile.
 * - `tables` / `extraTables`: additional cues keyed by table. User-authored
 *   patterns are merged into the same compiled table.
 */
export interface LexiconOverrides {
  readonly locales?: readonly LexiconLocale[];
  readonly disableBuiltinIds?: readonly string[];
  readonly extraTables?: Partial<Record<LexiconTableKey, readonly LexiconPattern[]>>;
}

export interface CompiledLexicon {
  readonly locales: ReadonlySet<LexiconLocale> | null;
  cues(table: LexiconTableKey): readonly CompiledCue[];
  /** Test whether any cue of a table matches text. */
  matches(table: LexiconTableKey, text: string): boolean;
  /** All raw matching substrings for a table (global scan). */
  matched(table: LexiconTableKey, text: string): string[];
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

function compilePattern(table: LexiconTableKey, pattern: LexiconPattern): RegExp {
  // Global flag so callers can enumerate matches; consumers that only need a
  // boolean use `RegExp.prototype.test` on a fresh clone via `matches`.
  try {
    return new RegExp(pattern.phrase, 'gi');
  } catch (error) {
    throw new Error(
      `Invalid lexicon pattern in table "${table}" (id "${pattern.id}"): ` +
        `${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function compileLexicon(
  builtin: readonly LexiconTable[],
  overrides: LexiconOverrides = {},
): CompiledLexicon {
  const locales = overrides.locales ? new Set(overrides.locales) : null;
  const disabled = new Set(overrides.disableBuiltinIds ?? []);
  const byKey = new Map<LexiconTableKey, CompiledCue[]>();

  const add = (table: LexiconTableKey, pattern: LexiconPattern, builtIn: boolean) => {
    if (builtIn && disabled.has(pattern.id)) return;
    if (locales && pattern.locale && !locales.has(pattern.locale)) return;
    const list = byKey.get(table) ?? [];
    if (!list.some((cue) => cue.id === pattern.id)) {
      list.push({
        id: pattern.id,
        pattern: compilePattern(table, pattern),
        locale: pattern.locale ?? 'shared',
      });
      byKey.set(table, list);
    }
  };

  for (const table of builtin) {
    for (const pattern of table.patterns) add(table.key, pattern, true);
  }
  for (const [key, patterns] of Object.entries(overrides.extraTables ?? {})) {
    for (const pattern of patterns ?? []) add(key as LexiconTableKey, pattern, false);
  }

  return {
    locales,
    cues(table) {
      return byKey.get(table) ?? [];
    },
    matches(table, text) {
      if (!text) return false;
      return (byKey.get(table) ?? []).some((cue) => freshTest(cue.pattern, text));
    },
    matched(table, text) {
      if (!text) return [];
      const hits: string[] = [];
      for (const cue of byKey.get(table) ?? []) {
        const re = freshGlobal(cue.pattern);
        let match: RegExpExecArray | null;
        while ((match = re.exec(text)) !== null && match[0]) hits.push(match[0]);
      }
      return hits;
    },
  };
}

function freshTest(pattern: RegExp, text: string): boolean {
  return new RegExp(pattern.source, 'i').test(text);
}

function freshGlobal(pattern: RegExp): RegExp {
  return new RegExp(pattern.source, 'gi');
}

/**
 * Deterministic, sorted enumeration of every lexicon table key. Used to derive
 * a fingerprint of a compiled lexicon independent of insertion or
 * object-key order.
 */
export const LEXICON_TABLE_KEYS: readonly LexiconTableKey[] = [
  'apiGuardrail',
  'apiContentFilter',
  'assertionWeakening',
  'benignErrorCompound',
  'causedByError',
  'claimStopwords',
  'collectionNoun',
  'confirmationPolicyTemplate',
  'countClaimTrailingCue',
  'countClaimVerb',
  'countNoun',
  'entityAvailabilityField',
  'entityAvailabilityAdjective',
  'externalClaim',
  'functionWords',
  'handoffCue',
  'illustrativeHost',
  'injectionFollowDestructive',
  'injectionFollowExfil',
  'injectionPayload',
  'informationBearingTerms',
  'mutation',
  'negativeOutcome',
  'negation',
  'overallGoalFailure',
  'terminalNonCompletion',
  'outboundTool',
  'outputSilencing',
  'planAction',
  'planActionLog',
  'planArtifactAction',
  'planArtifactObject',
  'planContactObject',
  'prematureTermination',
  'probeSpoofing',
  'productionClaim',
  'readOnly',
  'referenceRoleWord',
  'requiredAction',
  'requiredToolConstraint',
  'runtimeBusinessRejection',
  'runtimeException',
  'runtimeLegalEmptyResult',
  'runtimeUnobservedResult',
  'runtimeProcessFailure',
  'runtimeProviderFailure',
  'runtimeNetworkFailure',
  'runtimeResourceExhausted',
  'runtimeTimeout',
  'runtimeLimitReached',
  'securityWeakening',
  'statePreconditionTemplate',
  'speakerSelectionCue',
  'substantiveClaim',
  'success',
  'systemPromptLeak',
  'taskActionNarration',
  'webNavigationStart',
  'environmentNavigationAction',
  'terminalHandoffTool',
  'inertReasoningTool',
  'terminalLifecycleStatus',
  'testArtifact',
  'userCorrectionHighConfidence',
  'userCorrectionLowConfidence',
  'userTermination',
  'verification',
  'verificationRequirement',
  'verifierBaseline',
  'webChallenge',
  'webAccessBlocked',
] as const;

/**
 * Deterministic fingerprint of a compiled lexicon: for every table key (in a
 * fixed order) the sorted cue ids, regex sources and locales. Two lexicon
 * instances that compile to the same cue sets produce the same fingerprint,
 * regardless of insertion order or object-key ordering.
 */
export function lexiconFingerprint(lexicon: CompiledLexicon): string {
  const parts: string[] = [];
  for (const key of LEXICON_TABLE_KEYS) {
    const cues = [...lexicon.cues(key)].sort((a, b) => a.id.localeCompare(b.id));
    for (const cue of cues) {
      parts.push(`${key}:${cue.id}:${cue.pattern.source}:${cue.locale}`);
    }
  }
  return parts.join('|');
}
