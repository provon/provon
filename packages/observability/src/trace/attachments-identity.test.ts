import { describe, expect, it } from 'vitest';
import { hashOmittedTraceAttachment } from './attachments.js';

describe('Omitted attachment identity hash golden vectors', () => {
  it('real call-site vectors stay byte-for-byte stable', () => {
    expect(
      hashOmittedTraceAttachment(['text/plain', '128', 'attachment exceeds maximum size']),
    ).toBe('obom2skblpihh7jtr');
    expect(hashOmittedTraceAttachment(['text/plain', '0', ''])).toBe('obom2idqfh31j3jkl');
    expect(hashOmittedTraceAttachment(['text/plain', 'large_text', 'forced body'])).toBe(
      'obom1o2q33x0u0h55',
    );
  });

  it('different segment groupings hash differently (JSON encoding keeps boundaries)', () => {
    expect(hashOmittedTraceAttachment(['ab'])).toBe('obom36u7uc7slptsy');
    expect(hashOmittedTraceAttachment(['a', 'b'])).toBe('obom2noh55n6usgbs');
    expect(hashOmittedTraceAttachment(['a', ''])).not.toBe(hashOmittedTraceAttachment(['a']));
    expect(hashOmittedTraceAttachment([])).toBe('obom054uvgwr2ih7p');
    expect(hashOmittedTraceAttachment([''])).toBe('obom3mpitycgwc4c9');
    expect(hashOmittedTraceAttachment([])).not.toBe(hashOmittedTraceAttachment(['']));
  });

  it('U+00FF inside a part cannot masquerade as a segment boundary', () => {
    expect(hashOmittedTraceAttachment(['aÿ', 'b'])).toBe('obom0d2t5hl4zqhpf');
    expect(hashOmittedTraceAttachment(['a', 'ÿb'])).toBe('obom2nfp27wquq1nh');
    expect(hashOmittedTraceAttachment(['aÿ', 'b'])).not.toBe(
      hashOmittedTraceAttachment(['a', 'ÿb']),
    );
  });

  it('non-ASCII hashes distinctly; different orderings and emoji differ', () => {
    expect(hashOmittedTraceAttachment(['测试'])).toBe('obom2h3b5hjtwgywt');
    expect(hashOmittedTraceAttachment(['😀'])).toBe('obom3mmch0jjdccz4');
    expect(hashOmittedTraceAttachment(['测试'])).not.toBe(hashOmittedTraceAttachment(['试测']));
    expect(hashOmittedTraceAttachment(['😀'])).not.toBe(hashOmittedTraceAttachment(['😁']));
  });

  it('reproduces fixed vectors for kana, Hangul, Arabic and accented-Latin parts', () => {
    expect(hashOmittedTraceAttachment(['テキスト-添付'])).toBe('obom19iv02yzo6q7t');
    expect(hashOmittedTraceAttachment(['첨부-파일'])).toBe('obom30ar96lrv02o6');
    expect(hashOmittedTraceAttachment(['مرفق-نص'])).toBe('obom016p1slk6rd1w');
    expect(hashOmittedTraceAttachment(['cafétéria-ñ'])).toBe('obom1s53c3xmigzzd');
    expect(hashOmittedTraceAttachment(['안녕'])).toBe('obom344s2gstd8exq');
    expect(hashOmittedTraceAttachment(['녕안'])).toBe('obom3jhqf1w3oz9kg');
    expect(hashOmittedTraceAttachment(['안녕'])).not.toBe(hashOmittedTraceAttachment(['녕안']));
  });

  it('suffix stays fixed at 13 base36 chars; the prefix is always obom', () => {
    for (const parts of [
      [],
      [''],
      ['a'],
      ['测试', 'x'],
      ['aÿ', 'b'],
      ['café'],
      ['セッション'],
      ['한국어'],
      ['مرجع-مرفق'],
    ]) {
      const id = hashOmittedTraceAttachment(parts);
      expect(id.startsWith('obom')).toBe(true);
      expect(id.slice(4)).toMatch(/^[0-9a-z]{13}$/);
    }
  });
});
