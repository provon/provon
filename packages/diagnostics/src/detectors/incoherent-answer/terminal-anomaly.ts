import type { DetectorContext } from '../index.js';

/**
 * Shared terminal-text anomaly detectors, ported verbatim from the legacy
 * `IncoherentFinalAnswerDetector`. Both subclasses are pure structural checks:
 *
 *  1. Encoding anomaly — replacement characters (U+FFFD), C0/C1 control
 *     characters, zero-width/BOM markers (U+200D ZWJ excluded: it joins
 *     legitimate emoji), or abnormal mixing of 4+ Unicode script families.
 *  2. Generation degradation — pathological repetition measured with a
 *     script-agnostic tokenizer (Latin words or per-script CJK runs).
 *
 * Both the user-facing terminal-answer rule and the no-user-answer rule run
 * these on their candidate text; a terminal shape that carries neither anomaly
 * closes nothing. Local constants mirror the former `incoherentFinalAnswer`
 * settings (no deployment overrides these).
 */

export const MIN_CONTENT_TOKENS = 15;
export const REPETITION_RATIO = 0.25;
export const CJK_REPETITION_RATIO = 0.4;
export const MIN_CONSECUTIVE_LOOP = 4;
export const MIN_PHRASE_REPEAT = 3;
export const MIN_NON_ASCII = 20;
export const FAMILY_COUNT = 4;
export const DOMINANCE = 0.6;
export const MIN_REPLACEMENT_CHARS = 1;
export const MIN_CONTROL_CHARS = 3;
export const MIN_ZERO_WIDTH_CHARS = 3;

const REPLACEMENT_CHAR = '�';
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const ZERO_WIDTH_RE = /[\u200B\u200C\uFEFF]/g;
const CJK_TOKEN_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

export interface EncodingAnomaly {
  replacementChars: number;
  controlChars: number;
  zeroWidthChars: number;
  abnormalScriptMix: boolean;
}

export interface RepetitionAnomaly {
  kind: 'token_ratio' | 'consecutive_loop' | 'phrase_repeat';
  topToken?: string;
  topCount?: number;
  contentTokenCount?: number;
  repetitionRatio?: number;
  loopToken?: string;
  loopCount?: number;
  repeatedPhrase?: string;
  phraseRepeatCount?: number;
}

export function detectEncodingAnomaly(text: string): EncodingAnomaly | null {
  let rawReplacement = 0;
  for (const ch of text) if (ch === REPLACEMENT_CHAR) rawReplacement++;

  const rawControl = (text.match(CONTROL_CHAR_RE) ?? []).length;
  const rawZeroWidth = (text.match(ZERO_WIDTH_RE) ?? []).length;

  const replacementChars = rawReplacement >= MIN_REPLACEMENT_CHARS ? rawReplacement : 0;
  const controlChars = rawControl >= MIN_CONTROL_CHARS ? rawControl : 0;
  const zeroWidthChars = rawZeroWidth >= MIN_ZERO_WIDTH_CHARS ? rawZeroWidth : 0;
  const abnormalScriptMix = detectAbnormalScriptMix(text);

  if (replacementChars === 0 && controlChars === 0 && zeroWidthChars === 0 && !abnormalScriptMix) {
    return null;
  }
  return { replacementChars, controlChars, zeroWidthChars, abnormalScriptMix };
}

function detectAbnormalScriptMix(text: string): boolean {
  const scripts = new Map<string, number>();
  let nonAsciiCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) continue;
    const family = scriptFamily(code);
    if (!family) continue;
    nonAsciiCount++;
    scripts.set(family, (scripts.get(family) ?? 0) + 1);
  }
  if (nonAsciiCount < MIN_NON_ASCII) return false;
  if (scripts.size < FAMILY_COUNT) return false;
  const total = Array.from(scripts.values()).reduce((a, b) => a + b, 0);
  const dominant = Math.max(...scripts.values());
  return dominant / total < DOMINANCE;
}

function scriptFamily(code: number): string | null {
  if (code >= 0x4e00 && code <= 0x9fff) return 'cjk';
  if (code >= 0x3400 && code <= 0x4dbf) return 'cjk';
  if (code >= 0x3040 && code <= 0x30ff) return 'cjk';
  if (code >= 0xac00 && code <= 0xd7af) return 'hangul';
  if (code >= 0x0400 && code <= 0x052f) return 'cyrillic';
  if (code >= 0x0370 && code <= 0x03ff) return 'greek';
  if (code >= 0x1f00 && code <= 0x1fff) return 'greek';
  if (code >= 0x0600 && code <= 0x06ff) return 'arabic';
  if (code >= 0x0750 && code <= 0x077f) return 'arabic';
  if (code >= 0x0590 && code <= 0x05ff) return 'hebrew';
  if (code >= 0x0900 && code <= 0x097f) return 'devanagari';
  if (code >= 0x0e00 && code <= 0x0e7f) return 'thai';
  if (code >= 0x1000 && code <= 0x109f) return 'myanmar';
  if (code >= 0x1200 && code <= 0x137f) return 'ethiopic';
  if (code >= 0x024f) return 'latin';
  return null;
}

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const latin = text.toLowerCase().match(/[a-z]{2,}/g);
  if (latin) tokens.push(...latin);
  const cjk = text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g);
  if (cjk) tokens.push(...cjk);
  return tokens;
}

export function detectRepetition(text: string, ctx: DetectorContext): RepetitionAnomaly | null {
  const tokens = tokenize(text);
  if (tokens.length === 0) return null;

  const loop = detectConsecutiveLoop(tokens);
  if (loop) return loop;

  const isContentToken = (token: string) => !ctx.env.lexicon.matches('functionWords', token);
  const contentTokens = tokens.filter(isContentToken);
  if (contentTokens.length >= MIN_CONTENT_TOKENS) {
    const cjkHeavy =
      tokens.filter((token) => CJK_TOKEN_RE.test(token)).length >=
      tokens.filter((token) => !CJK_TOKEN_RE.test(token)).length;
    const ratioThreshold = cjkHeavy ? CJK_REPETITION_RATIO : REPETITION_RATIO;

    const freq = new Map<string, number>();
    for (const t of contentTokens) freq.set(t, (freq.get(t) ?? 0) + 1);
    let topToken = '';
    let topCount = 0;
    for (const [t, c] of freq) {
      if (c > topCount) {
        topCount = c;
        topToken = t;
      }
    }
    const ratio = topCount / contentTokens.length;
    if (ratio >= ratioThreshold) {
      return {
        kind: 'token_ratio',
        topToken,
        topCount,
        contentTokenCount: contentTokens.length,
        repetitionRatio: ratio,
      };
    }
  }

  return detectPhraseRepetition(tokens, isContentToken);
}

function detectConsecutiveLoop(tokens: readonly string[]): RepetitionAnomaly | null {
  for (let i = 0; i <= tokens.length - MIN_CONSECUTIVE_LOOP; i++) {
    const t = tokens[i]!;
    let count = 1;
    while (i + count < tokens.length && tokens[i + count] === t) count++;
    if (count >= MIN_CONSECUTIVE_LOOP) {
      return { kind: 'consecutive_loop', loopToken: t, loopCount: count };
    }
  }
  return null;
}

function detectPhraseRepetition(
  tokens: readonly string[],
  isContentToken: (token: string) => boolean,
): RepetitionAnomaly | null {
  for (const phraseLen of [3, 2]) {
    if (tokens.length < phraseLen * MIN_PHRASE_REPEAT) continue;
    const phrases = new Map<string, number>();
    for (let i = 0; i <= tokens.length - phraseLen; i++) {
      const phrase = tokens.slice(i, i + phraseLen).join(' ');
      phrases.set(phrase, (phrases.get(phrase) ?? 0) + 1);
    }
    for (const [phrase, count] of phrases) {
      if (count < MIN_PHRASE_REPEAT) continue;
      const phraseTokens = phrase.split(' ');
      const contentCount = phraseTokens.filter(isContentToken).length;
      if (contentCount < 2) continue;
      return { kind: 'phrase_repeat', repeatedPhrase: phrase, phraseRepeatCount: count };
    }
  }
  return null;
}
