export type HighlightLanguage = 'javascript' | 'python' | 'go' | 'shell';

export type HighlightToken = {
  text: string;
  className: string;
};

const tokenClass = {
  plain: 'text-foreground',
  keyword: 'text-syntax-keyword',
  string: 'text-syntax-string',
  number: 'text-syntax-number',
  functionName: 'text-syntax-function',
  property: 'text-syntax-property',
  constant: 'text-syntax-constant',
  comment: 'text-muted-foreground',
  operator: 'text-muted-foreground',
};

const pythonKeywords = new Set([
  'False',
  'None',
  'True',
  'and',
  'as',
  'class',
  'def',
  'from',
  'import',
  'in',
  'is',
  'not',
  'or',
  'return',
  'with',
]);
const javascriptKeywords = new Set([
  'await',
  'const',
  'export',
  'from',
  'import',
  'let',
  'new',
  'return',
]);
const goKeywords = new Set([
  'case',
  'chan',
  'const',
  'default',
  'defer',
  'else',
  'for',
  'func',
  'go',
  'if',
  'import',
  'interface',
  'map',
  'nil',
  'package',
  'range',
  'return',
  'select',
  'struct',
  'switch',
  'type',
  'var',
]);
const shellKeywords = new Set(['curl', 'export']);

export function highlightCode(code: string, language: HighlightLanguage): HighlightToken[][] {
  return code.split('\n').map((line) => highlightLine(line, language));
}

function highlightLine(line: string, language: HighlightLanguage): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let index = 0;

  while (index < line.length) {
    const char = line[index] ?? '';
    const nextChar = line[index + 1] ?? '';

    if ((language === 'python' || language === 'shell') && char === '#') {
      tokens.push({ text: line.slice(index), className: tokenClass.comment });
      break;
    }
    if ((language === 'javascript' || language === 'go') && char === '/' && nextChar === '/') {
      tokens.push({ text: line.slice(index), className: tokenClass.comment });
      break;
    }
    if (
      char === '"' ||
      char === "'" ||
      ((language === 'javascript' || language === 'go') && char === '`')
    ) {
      const stringEnd = scanStringEnd(line, index, char);
      tokens.push({
        text: line.slice(index, stringEnd),
        className: tokenClass.string,
      });
      index = stringEnd;
      continue;
    }
    if (isNumberStart(char)) {
      const numberEnd = scanWhile(line, index, (value) => /[\d.]/.test(value));
      tokens.push({
        text: line.slice(index, numberEnd),
        className: tokenClass.number,
      });
      index = numberEnd;
      continue;
    }
    if (isIdentifierStart(char)) {
      const wordEnd = scanWhile(line, index, isIdentifierPart);
      const word = line.slice(index, wordEnd);
      tokens.push({
        text: word,
        className: tokenClassForWord(line, index, wordEnd, word, language),
      });
      index = wordEnd;
      continue;
    }
    if (/[{}()[\],.:=+\-*/<>|&\\]/.test(char)) {
      tokens.push({ text: char, className: tokenClass.operator });
      index += 1;
      continue;
    }

    tokens.push({ text: char, className: tokenClass.plain });
    index += 1;
  }

  return tokens;
}

function scanStringEnd(line: string, start: number, quote: string): number {
  let index = start + 1;
  while (index < line.length) {
    if (line[index] === '\\') {
      index += 2;
      continue;
    }
    if (line[index] === quote) return index + 1;
    index += 1;
  }
  return line.length;
}

function scanWhile(line: string, start: number, predicate: (value: string) => boolean): number {
  let index = start;
  while (index < line.length && predicate(line[index] ?? '')) {
    index += 1;
  }
  return index;
}

function tokenClassForWord(
  line: string,
  start: number,
  end: number,
  word: string,
  language: HighlightLanguage,
): string {
  const keywordSet =
    language === 'python'
      ? pythonKeywords
      : language === 'javascript'
        ? javascriptKeywords
        : language === 'go'
          ? goKeywords
          : shellKeywords;
  const nextMeaningfulChar = line.slice(end).trimStart()[0];
  const previousChar = line[start - 1];

  if (keywordSet.has(word)) return tokenClass.keyword;
  if (previousChar === '.') return tokenClass.property;
  if (nextMeaningfulChar === '(') return tokenClass.functionName;
  if (/^[A-Z][A-Z0-9_]*$/.test(word)) return tokenClass.constant;
  return tokenClass.plain;
}

function isNumberStart(value: string): boolean {
  return /\d/.test(value);
}

function isIdentifierStart(value: string): boolean {
  return /[A-Za-z_$]/.test(value);
}

function isIdentifierPart(value: string): boolean {
  return /[A-Za-z0-9_$]/.test(value);
}
