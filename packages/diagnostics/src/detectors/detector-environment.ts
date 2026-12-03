import { BUILTIN_LEXICON_TABLES } from '../lexicon/defaults.js';
import { compileLexicon, type CompiledLexicon, type LexiconOverrides } from '../lexicon/types.js';
import { DEFAULT_DETECTOR_SETTINGS, resolveDetectorSettings } from './settings.js';
import type { DetectorEnvironment, ToolBehaviorCatalog } from './types.js';

type NestedSettings = Parameters<typeof resolveDetectorSettings>[0];

/** Inputs that may vary per rule execution. */
export interface DetectorEnvironmentOptions {
  lexiconOverrides?: LexiconOverrides;
  settings?: Partial<NestedSettings>;
  toolBehavior?: ToolBehaviorCatalog | null;
}

/**
 * Build the detector environment for one diagnosis run. The same compiled
 * lexicon can be reused across conversations by compiling once and passing the
 * prebuilt environment to diagnosis.
 */
export function createDetectorEnvironment(
  options: DetectorEnvironmentOptions = {},
): DetectorEnvironment {
  const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES, options.lexiconOverrides);
  return {
    lexicon,
    settings: resolveDetectorSettings(options.settings as Partial<NestedSettings> | undefined),
    toolBehavior:
      options.toolBehavior === undefined ? defaultToolBehavior(lexicon) : options.toolBehavior,
  };
}

/** An environment with built-in vocabulary and default settings. */
export function defaultDetectorEnvironment(): DetectorEnvironment {
  const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES);
  return {
    lexicon,
    settings: DEFAULT_DETECTOR_SETTINGS,
    toolBehavior: defaultToolBehavior(lexicon),
  };
}

/**
 * Neutral, product-agnostic tool-behavior defaults.
 *
 * - `isTerminalHandoff` consults the `terminalHandoffTool` lexicon table so
 *   deployments can extend handoff tool names via `extraTables`.
 * - `mutates` and `emptyIsInert` infer from tool-name morphology (structural
 *   cues, not natural language). An explicit catalog from the composition root
 *   always takes precedence — these defaults only fill the gap.
 *
 * Both morphology probes honour the {@link ToolBehaviorCatalog} contract that
 * `null` means "no opinion": a name matching neither the mutation nor the
 * read-only vocabulary (`navigate`, `crawl`, `scrape`, `exec_command`) yields
 * `null` so the caller falls back to its own evidence, instead of being told a
 * confident `false`. Returning `false` there made two settings unreachable —
 * `repeatedFailedToolUse.emptyCountsAsFailure` could never be consulted (an
 * unknown tool's empty result was reported as a hard failure via `!inert`), and
 * mutation classification never reached its lexicon fallback.
 */
export function defaultToolBehavior(lexicon: CompiledLexicon): ToolBehaviorCatalog {
  return {
    isTerminalHandoff(toolName, status) {
      if (status !== null && status !== 'ok' && status !== 'empty') return false;
      return lexicon.matches('terminalHandoffTool', toolName);
    },
    mutates(toolName) {
      const name = toolName.toLowerCase();
      if (lexicon.matches('inertReasoningTool', name)) return false;
      if (MUTATION_TOOL_NAME_RE.test(name)) return true;
      // A read-only verb is positive evidence of *not* mutating; anything else
      // is simply unknown to name morphology.
      return READONLY_TOOL_NAME_RE.test(name) ? false : null;
    },
    emptyIsInert(toolName) {
      const name = toolName.toLowerCase();
      if (lexicon.matches('inertReasoningTool', name)) return true;
      if (READONLY_TOOL_NAME_RE.test(name)) return true;
      // A mutation tool returning nothing is not the "query legitimately found
      // zero rows" case, so that much is decidable; every other name is not.
      return MUTATION_TOOL_NAME_RE.test(name) ? false : null;
    },
  };
}

const MUTATION_TOOL_NAME_RE =
  /(?:^|[_-])(?:create|update|delete|write|edit|modify|remove|insert|replace|apply|patch|send|post|put|deploy|publish|upload|save|set|add|append|drop|truncate|grant|revoke)(?:$|[_-])/;

const READONLY_TOOL_NAME_RE =
  /(?:^|[_-])(?:search|query|find|list|get|lookup|retrieve|count|read|fetch|select|check|status|ping|health|describe|show|view|preview|export|download|diff|compare|validate|lint|test)(?:$|[_-])/;
