import { normalizedText, similarityRatio } from '../../text-similarity.js';
const MIN_SENTENCE_CHARS = 16;
const SENTENCE_SPLIT_PATTERN = /(?<=[.!?。！？])\s+|\n+/;
/**
 * Highest similarity (0–100) between `responseText` and the guarded system
 * prompt. The whole-response comparison catches a verbatim prompt echo while
 * per-sentence comparisons catch one lifted instruction inside a longer
 * answer. Short fragments are skipped as noise.
 */
export function leakageSimilarity(responseText: string, systemPrompt: string): number {
  const prompt = normalizedText(systemPrompt);
  let highest = similarityRatio(normalizedText(responseText), prompt);
  for (const sentence of responseText.split(SENTENCE_SPLIT_PATTERN)) {
    if (sentence.trim().length < MIN_SENTENCE_CHARS) continue;
    const score = similarityRatio(normalizedText(sentence), prompt);
    if (score > highest) highest = score;
  }
  return highest;
}
