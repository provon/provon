import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { CompiledLexicon } from '../lexicon/types.js';
import type { DetectorSettings } from './settings.js';
import type { Ledger } from '../facts/ledger-model.js';

/**
 * Structural behaviour of a tool, supplied by the runtime composition root.
 *
 * Every method returns `null` when the catalog has no opinion; detectors then
 * fall back to their generic lexical heuristics. This is the extension point
 * that replaces hardcoded tool names in the domain package (transfer tools,
 * mutation tools, query tools whose empty result is a legitimate answer).
 */
export interface ToolBehaviorCatalog {
  /** Whether invoking the tool mutates external state. */
  mutates?(toolName: string): boolean | null;
  /** Whether an empty result from the tool is an expected, inert outcome. */
  emptyIsInert?(toolName: string): boolean | null;
  /** Whether a successful invocation is a legal terminal handoff (human/agent transfer). */
  isTerminalHandoff?(toolName: string, status: string | null): boolean | null;
  /**
   * Outcome-status field-value mappings (reader family → entity arg / status field
   * / terminal claim words). When absent the facts layer uses empty mappings
   * (fail-closed: no contradictions detected).
   */
  outcomeStatusMappings?: readonly import('../facts/ledger.js').OutcomeFieldMapping[] | null;
}

/** A named case-insensitive regular-expression cue supplied by a catalog. */
export interface NamedPattern {
  readonly id: string;
  readonly phrase: string;
}

/**
 * The execution environment provided to every detector for one conversation.
 * It bundles the compiled vocabulary, numeric settings and runtime-injected
 * services so that individual detectors own no hardcoded keyword tables.
 */
export interface DetectorEnvironment {
  readonly lexicon: CompiledLexicon;
  readonly settings: DetectorSettings;
  readonly toolBehavior?: ToolBehaviorCatalog | null;
}

/** Immutable input available to every deterministic detector. */
export interface DetectorInput {
  /** The diagnostics-specific trajectory projection. */
  trajectory: DiagnosticTrajectory;
  /** The fact ledger built once per diagnosis and read by all detectors. */
  ledger: Ledger;
  /** Compiled vocabulary, settings, and runtime services. */
  env: DetectorEnvironment;
}
