import { RedactionTokens, type RedactionSource } from './redaction-tokens.js';
import { parseJsonRecord, hashText } from '../json.js';
import { integerParam, stringSetParam } from '../rule-params.js';
import type { GuardrailScanInput } from '../scan-input.js';
import type { GuardrailMatch } from '../types.js';
import type { SensitiveValueReplacer } from './pseudonym.js';
import { redactionModeOf } from './redaction-mode.js';
import { maskToolResultContents, restoreToolResultContents } from '../tool-exchange.js';
import { selectSensitiveDetectors, type SensitiveContentKind } from './detectors.js';
import { type SensitiveMatch, collectSensitiveMatches } from './matches.js';
import { type MatchReplacement, redactWithMatches } from './redaction.js';

/**
 * Scans the parsed request body value by value. JSON parsing has already decoded
 * `\u0040`-style escapes, so an entity hidden that way cannot bypass the scan,
 * and redaction rewrites only the affected string values rather than raw wire
 * bytes. Returns null when the body carries no sensitive content.
 *
 * A shared exchange vault lets the delivery stage unmask caller-submitted
 * values back onto the client response while stored traces keep the tokens.
 */
export async function matchSensitiveJson(
  body: Record<string, unknown>,
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
  vault?: RedactionTokens,
  replacer?: SensitiveValueReplacer,
): Promise<GuardrailMatch | null> {
  const findings: SensitiveMatch[] = [];
  const tokens = vault ?? new RedactionTokens();
  const mode = redactionModeOf(params);
  if (mode === 'pseudonymization' && replacer) {
    await replacer.prime(collectJsonMatches(body, kind, params));
  }
  const redactedBody = redactJsonValue(body, kind, params, findings, tokens, 'input', {
    mode,
    replacer,
  });
  if (findings.length === 0) return null;
  const allowedMatches = integerParam(params, 'maxAllowedMatches', 0);
  if (findings.length <= allowedMatches) return null;
  return guardrailMatchFromFindings(kind, findings, allowedMatches, JSON.stringify(redactedBody));
}

export async function matchSensitiveContent(
  text: string,
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
  vault?: RedactionTokens,
  replacer?: SensitiveValueReplacer,
): Promise<GuardrailMatch | null> {
  if (!text) return null;
  const detectors = selectSensitiveDetectors(kind, stringSetParam(params, 'categories'));
  if (detectors.length === 0) return null;
  const allowedMatches = integerParam(params, 'maxAllowedMatches', 0);
  const matches = collectSensitiveMatches(text, kind, params);
  if (matches.length === 0 || matches.length <= allowedMatches) return null;
  const mode = redactionModeOf(params);
  if (mode === 'pseudonymization' && replacer) await replacer.prime(matches);
  const tokens = vault ?? new RedactionTokens();
  const redactedText = redactWithMatches(text, matches, tokens, 'output', { mode, replacer });
  return guardrailMatchFromFindings(
    kind,
    matches,
    allowedMatches,
    redactedText !== text ? redactedText : undefined,
  );
}

/**
 * Unified sensitive-content entry for the guardrail catalog.
 *
 * Input bodies are scanned through their parsed JSON values: decoding the
 * container first closes unicode-escape bypasses (e.g. an `@` written as
 * `\u0040`) and lets redaction rewrite only the affected values. Bodies that
 * cannot be parsed fall back to a raw-text scan rather than skipping
 * protection.
 *
 * `includeToolResults: false` removes decoded tool-result payloads from the
 * scan scope (all three protocols), while leaving the request's tool results
 * untouched in any transform rewrite.
 */
export async function matchSensitiveGuardrail(
  input: GuardrailScanInput,
  kind: SensitiveContentKind,
): Promise<GuardrailMatch | null> {
  if (input.direction === 'output') {
    return matchSensitiveContent(
      input.bodyText,
      kind,
      input.config,
      input.vault,
      input.valueReplacer,
    );
  }
  const parsedBody = input.body ?? parseJsonRecord(input.bodyText);
  if (!parsedBody) {
    return matchSensitiveContent(
      input.bodyText,
      kind,
      input.config,
      input.vault,
      input.valueReplacer,
    );
  }
  if (input.config?.includeToolResults === false) {
    return matchSensitiveJsonExcludingToolResults(
      parsedBody,
      kind,
      input.config,
      input.vault,
      input.valueReplacer,
    );
  }
  return matchSensitiveJson(parsedBody, kind, input.config, input.vault, input.valueReplacer);
}

async function matchSensitiveJsonExcludingToolResults(
  body: Record<string, unknown>,
  kind: SensitiveContentKind,
  config: Record<string, unknown> | undefined,
  vault?: RedactionTokens,
  replacer?: SensitiveValueReplacer,
): Promise<GuardrailMatch | null> {
  // JSON round-trip clone: the body came from parseJsonRecord, so it is plain
  // JSON and the clone never shares nodes with the live request.
  const scanBody = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  const saved = maskToolResultContents(scanBody, '');
  const match = await matchSensitiveJson(scanBody, kind, config, vault, replacer);
  if (match?.replacementBodyText) {
    const rewritten = JSON.parse(match.replacementBodyText) as Record<string, unknown>;
    restoreToolResultContents(rewritten, saved);
    match.replacementBodyText = JSON.stringify(rewritten);
  }
  return match;
}

/** Flattens every string leaf's matches so the replacer can prime in one batch. */
function collectJsonMatches(
  body: unknown,
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
): SensitiveMatch[] {
  const collected: SensitiveMatch[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') {
      collected.push(...collectSensitiveMatches(node, kind, params));
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node && typeof node === 'object') {
      Object.values(node).forEach(walk);
    }
  };
  walk(body);
  return collected;
}

/** Builds the telemetry-facing match shape, hashing the first leaked value. */
export async function guardrailMatchFromFindings(
  kind: SensitiveContentKind,
  matches: readonly SensitiveMatch[],
  limit: number,
  replacementBodyText?: string,
  count?: number,
): Promise<GuardrailMatch> {
  const first = matches[0]!;
  const categories = [...new Set(matches.map((match) => match.category))].sort();
  const reportedCount = count ?? matches.length;
  return {
    metric: kind === 'pii' ? 'pii_match_count' : 'secret_match_count',
    value: reportedCount,
    limit,
    category: first.category,
    location: { path: first.path ?? '', start: first.start, end: first.end },
    evidence: {
      'provon.guard.match.count': reportedCount,
      'provon.guard.match.category': first.category,
      'provon.guard.match.categories': categories,
      'provon.guard.value_hash': await hashText(first.value),
    },
    ...(replacementBodyText ? { replacementBodyText } : {}),
  };
}

function redactJsonValue(
  value: unknown,
  kind: SensitiveContentKind,
  params: Record<string, unknown> | undefined,
  findings: SensitiveMatch[],
  tokens: RedactionTokens,
  source: RedactionSource = 'output',
  redaction: MatchReplacement,
  path = '',
): unknown {
  if (typeof value === 'string') {
    const matches = collectSensitiveMatches(value, kind, params);
    if (matches.length === 0) return value;
    findings.push(...matches.map((match) => ({ ...match, path })));
    return redactWithMatches(value, matches, tokens, source, redaction);
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      redactJsonValue(entry, kind, params, findings, tokens, source, redaction, `${path}/${index}`),
    );
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        redactJsonValue(
          entry,
          kind,
          params,
          findings,
          tokens,
          source,
          redaction,
          `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`,
        ),
      ]),
    );
  }
  return value;
}
