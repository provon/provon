/**
 * Small lexical tokenizer shared by question evidence recall and precedent
 * ranking: Latin words of two or more characters (common function words
 * removed) plus Han bigrams, so Chinese questions match without segmentation.
 */
const QUESTION_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'be',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'how',
  'in',
  'is',
  'it',
  'my',
  'of',
  'on',
  'or',
  'our',
  'please',
  'should',
  'that',
  'the',
  'this',
  'to',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'with',
  'would',
  'you',
  'your',
]);

function isHan(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (code >= 0x3400 && code <= 0x4dbf) || (code >= 0x4e00 && code <= 0x9fff);
}

export function tokenizeQueryTerms(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase();
  const terms: string[] = [];
  let latin = '';
  const flushLatin = () => {
    if (latin.length >= 2 && !QUESTION_STOPWORDS.has(latin)) terms.push(latin);
    latin = '';
  };
  for (const char of normalized) {
    if (/[\p{L}\p{N}]/u.test(char) && !isHan(char)) latin += char;
    else flushLatin();
  }
  flushLatin();
  for (const run of normalized.match(/[\u3400-\u4dbf\u4e00-\u9fff]+/g) ?? []) {
    if (run.length === 1) terms.push(run);
    for (let index = 0; index + 1 < run.length; index += 1) {
      terms.push(run.slice(index, index + 2));
    }
  }
  return [...new Set(terms)];
}
