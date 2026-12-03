import { parseJsonRecord, hashText } from '../../json.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailScanInput } from '../../scan-input.js';
import { collectWordListMatches, type WordListMatch } from './matches.js';
import { redactWordList } from './redaction.js';
export async function matchWordListGuardrail(
  input: GuardrailScanInput,
): Promise<GuardrailMatch | null> {
  if (input.direction === 'input') {
    const parsedBody = input.body ?? parseJsonRecord(input.bodyText);
    if (parsedBody) return matchJsonBody(parsedBody, input);
  }
  return matchRawText(input.bodyText, input);
}

async function matchRawText(
  text: string,
  input: GuardrailScanInput,
): Promise<GuardrailMatch | null> {
  const matches = collectWordListMatches(text, input.config);
  if (matches.length === 0) return null;
  return wordListGuardrailMatch(
    matches,
    input.action === 'transform' ? redactWordList(text, matches) : undefined,
  );
}

async function matchJsonBody(
  body: Record<string, unknown>,
  input: GuardrailScanInput,
): Promise<GuardrailMatch | null> {
  const findings: WordListMatch[] = [];
  const redactedBody = redactJsonValue(body, input.config, findings);
  if (findings.length === 0) return null;
  return wordListGuardrailMatch(
    findings,
    input.action === 'transform' ? JSON.stringify(redactedBody) : undefined,
  );
}

function redactJsonValue(
  value: unknown,
  config: Record<string, unknown> | undefined,
  findings: WordListMatch[],
  path = '',
): unknown {
  if (typeof value === 'string') {
    const matches = collectWordListMatches(value, config);
    if (matches.length === 0) return value;
    findings.push(...matches.map((match) => ({ ...match, path })));
    return redactWordList(value, matches);
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      redactJsonValue(entry, config, findings, `${path}/${index}`),
    );
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        redactJsonValue(
          entry,
          config,
          findings,
          `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`,
        ),
      ]),
    );
  }
  return value;
}

export async function wordListGuardrailMatch(
  matches: readonly WordListMatch[],
  replacementBodyText?: string,
): Promise<GuardrailMatch> {
  const first = matches[0]!;
  return {
    metric: 'banned_word_match_count',
    value: matches.length,
    limit: 0,
    category: first.category,
    location: { path: first.path ?? '', start: first.start, end: first.end },
    evidence: {
      'provon.guard.match.count': matches.length,
      'provon.guard.match.category': first.category,
      'provon.guard.value_hash': await hashText(first.value),
    },
    ...(replacementBodyText ? { replacementBodyText } : {}),
  };
}
