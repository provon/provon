import { describe, expect, it } from 'vitest';
import type { GuardrailRule } from '../../types.js';
const config = (overrides: Record<string, unknown> = {}): GuardrailRule['config'] => ({
  words: ['contoso', 'secret project'],
  ...overrides,
});

import { matchWordListGuardrail } from './match.js';
import type { GuardrailScanInput } from '../../scan-input.js';
const scanInput = (overrides: Partial<GuardrailScanInput> = {}): GuardrailScanInput => ({
  pluginId: 'provon.guard.word-list',
  config: config(),
  direction: 'output',
  action: 'block',
  bodyText: '',
  ...overrides,
});

describe('matchWordListGuardrail', () => {
  it('returns null on clean text', async () => {
    const result = await matchWordListGuardrail(scanInput({ bodyText: 'nothing to see here' }));
    expect(result).toBeNull();
  });

  it('reports a match with hashed evidence and no raw term', async () => {
    const result = await matchWordListGuardrail(scanInput({ bodyText: 'long live contoso' }));
    expect(result?.metric).toBe('banned_word_match_count');
    expect(result?.value).toBe(1);
    expect(result?.category).toBe('banned_word');
    expect(String(result?.evidence?.['provon.guard.value_hash'])).toMatch(/^(sha256|hash):/);
    expect(JSON.stringify(result)).not.toContain('contoso');
  });

  it('scans parsed JSON leaves and rewrites only affected values in transform mode', async () => {
    const body = {
      messages: [{ role: 'user', content: 'say something about contoso' }],
      safe: 'clean value',
    };
    const result = await matchWordListGuardrail(
      scanInput({
        direction: 'input',
        action: 'transform',
        body,
        bodyText: JSON.stringify(body),
      }),
    );
    expect(result?.replacementBodyText).toContain('[redacted]');
    expect(result?.replacementBodyText).toContain('clean value');
    expect(result?.replacementBodyText).not.toContain('contoso');
  });

  it('falls back to raw-text scanning when the body is not JSON', async () => {
    const result = await matchWordListGuardrail(
      scanInput({ bodyText: 'plain contoso prose', action: 'transform' }),
    );
    expect(result?.replacementBodyText).toBe('plain [redacted] prose');
  });

  it('omits the replacement body outside transform action', async () => {
    const result = await matchWordListGuardrail(
      scanInput({ bodyText: 'plain contoso prose', action: 'block' }),
    );
    expect(result?.replacementBodyText).toBeUndefined();
  });
});
