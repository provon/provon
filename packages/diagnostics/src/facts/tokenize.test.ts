import { describe, expect, it } from 'vitest';
import { morphTokens, stripMarkdownEmphasis, words, wordParts } from './tokenize.js';

describe('morphTokens', () => {
  it('keeps a hyphenated compound as one text token', () => {
    const tokens = morphTokens('The T-shirt is available');
    expect(tokens.map((t) => t.text)).toEqual(['the', 't-shirt', 'is', 'available']);
    const compound = tokens[1]!;
    expect(compound.compound).toBe(true);
    expect(compound.parts).toEqual(['t', 'shirt']);
    expect(compound.compact).toBe('tshirt');
    expect(compound.spaced).toBe('t shirt');
  });

  it('keeps multi-hyphen and underscore compounds whole', () => {
    expect(words('state-of-the-art pick-up user_id')).toEqual([
      'state-of-the-art',
      'pick-up',
      'user_id',
    ]);
  });

  it('does not treat a double hyphen or a spaced hyphen as a join', () => {
    expect(words('foo--bar')).toEqual(['foo', 'bar']);
    expect(words('T - shirt')).toEqual(['t', 'shirt']);
  });

  it('preserves unicode letters and mixed alnum identifiers', () => {
    expect(words('café x100 价格')).toEqual(['café', 'x100', '价格']);
  });

  it('preserves several non-Latin writing systems as whole word runs', () => {
    expect(words('東京メトロ  안녕하세요 مرحبا привет')).toEqual([
      '東京メトロ',
      '안녕하세요',
      'مرحبا',
      'привет',
    ]);
  });

  it('marks plain words as non-compound', () => {
    const [word] = morphTokens('shirt');
    expect(word!.compound).toBe(false);
    expect(word!.parts).toEqual(['shirt']);
    expect(word!.compact).toBe('shirt');
  });
});

describe('words and wordParts', () => {
  it('words keeps compounds whole while wordParts flattens them', () => {
    expect(words('two T-shirt options')).toEqual(['two', 't-shirt', 'options']);
    expect(wordParts('two T-shirt options')).toEqual(['two', 't', 'shirt', 'options']);
  });

  it('returns nothing for text without letters or digits', () => {
    expect(words('--- ... !!!')).toEqual([]);
  });
});

describe('stripMarkdownEmphasis', () => {
  it('removes paired emphasis and code markers', () => {
    expect(stripMarkdownEmphasis('for the color **red**')).toBe('for the color red');
    expect(stripMarkdownEmphasis('a __bold__ and `code` word')).toBe('a bold and code word');
    expect(stripMarkdownEmphasis('an *italic* word')).toBe('an italic word');
  });

  it('leaves list bullets and identifier underscores alone', () => {
    expect(stripMarkdownEmphasis('* bullet one\n* bullet two')).toBe('* bullet one\n* bullet two');
    expect(stripMarkdownEmphasis('user_id field')).toBe('user_id field');
  });
});
