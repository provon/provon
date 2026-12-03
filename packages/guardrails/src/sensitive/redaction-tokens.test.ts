import { describe, expect, it } from 'vitest';
import type { SensitiveCategory } from './detectors.js';
import {
  RedactionRestoreStream,
  RedactionTokens,
  findRedactionFragment,
  hasDanglingRedactionToken,
} from './redaction-tokens.js';

describe('RedactionTokens numbering and restore', () => {
  it('keeps the same string independent under different categories', () => {
    const tokens = new RedactionTokens();
    expect(tokens.assign({ category: 'email', value: 'same-value' })).toBe('<EMAIL_ADDRESS_1>');
    expect(tokens.assign({ category: 'ssn', value: 'same-value' })).toBe('<US_SSN_1>');
    expect(tokens.assign({ category: 'email', value: 'same-value' })).toBe('<EMAIL_ADDRESS_1>');
  });
  it('numbers values in first-assignment order and keeps counters per category', () => {
    const tokens = new RedactionTokens();
    const assign = (category: SensitiveCategory, value: string): string =>
      tokens.assign({ category, value });
    expect(assign('email', 'a@x.io')).toBe('<EMAIL_ADDRESS_1>');
    expect(assign('ssn', '123-45-6789')).toBe('<US_SSN_1>');
    expect(assign('email', 'b@x.io')).toBe('<EMAIL_ADDRESS_2>');
    expect(assign('email', 'c@x.io')).toBe('<EMAIL_ADDRESS_3>');
    expect(assign('ssn', '234-56-7890')).toBe('<US_SSN_2>');
  });
  it('defaults tokenFor to output provenance and honours an explicit source', () => {
    const tokens = new RedactionTokens();
    expect(tokens.tokenFor({ category: 'email', value: 'model@x.io' })).toBe('<EMAIL_ADDRESS_1>');
    expect(tokens.restore('<EMAIL_ADDRESS_1>')).toBe('<EMAIL_ADDRESS_1>');
    expect(tokens.tokenFor({ category: 'email', value: 'caller@x.io' }, 'input')).toBe(
      '<EMAIL_ADDRESS_2>',
    );
    expect(tokens.restore('<EMAIL_ADDRESS_2>')).toBe('caller@x.io');
  });
  it('restores repeated, adjacent and punctuation-bound tokens while leaving unknown ones', () => {
    const vault = new RedactionTokens();
    vault.assign({ category: 'email', value: 'ada@example.com' }, 'input');
    vault.assign({ category: 'email', value: 'grace@example.org' }, 'input');
    const text = '<EMAIL_ADDRESS_1> -> <EMAIL_ADDRESS_1>, <EMAIL_ADDRESS_2>. (<EMAIL_ADDRESS_9>)';
    const once = vault.restore(text);
    expect(once).toBe('ada@example.com -> ada@example.com, grace@example.org. (<EMAIL_ADDRESS_9>)');
    // Restore is a pure token substitution: a second pass changes nothing.
    expect(vault.restore(once)).toBe(once);
  });
  it('does not upgrade an output-only token on a second output assignment', () => {
    const vault = new RedactionTokens();
    vault.assign({ category: 'email', value: 'model@x.io' }, 'output');
    vault.assign({ category: 'email', value: 'model@x.io' }, 'output');
    expect(vault.hasRestorableValues).toBe(false);
    expect(vault.restore('<EMAIL_ADDRESS_1>')).toBe('<EMAIL_ADDRESS_1>');
  });
  it('namespaces vault keys by category', () => {
    expect(RedactionTokens.key('email', 'a@x.io')).toBe('email:a@x.io');
    expect(RedactionTokens.key('ssn', 'a@x.io')).toBe('ssn:a@x.io');
  });
});

describe('RedactionRestoreStream fragmentation', () => {
  function inputVault(): RedactionTokens {
    const vault = new RedactionTokens();
    vault.assign({ category: 'email', value: 'ada@example.com' }, 'input');
    vault.assign({ category: 'ssn', value: '123-45-6789' }, 'input');
    return vault;
  }
  it('reassembles a token for EVERY possible two-piece split point', () => {
    const text = 'reply <EMAIL_ADDRESS_1> now';
    for (let split = 0; split <= text.length; split += 1) {
      const restore = new RedactionRestoreStream(inputVault());
      const out =
        restore.transform(text.slice(0, split)) +
        restore.transform(text.slice(split)) +
        restore.flush();
      expect(out, `split at ${split}`).toBe('reply ada@example.com now');
    }
  });
  it('reassembles every split point when two tokens share the stream', () => {
    const text = '<EMAIL_ADDRESS_1>/<US_SSN_1>';
    for (let split = 0; split <= text.length; split += 1) {
      const restore = new RedactionRestoreStream(inputVault());
      const out =
        restore.transform(text.slice(0, split)) +
        restore.transform(text.slice(split)) +
        restore.flush();
      expect(out, `split at ${split}`).toBe('ada@example.com/123-45-6789');
    }
  });
  it('rejoins a token fragmented across three or more growing pieces', () => {
    const restore = new RedactionRestoreStream(inputVault());
    let out = restore.transform('go: <EMAIL');
    expect(out).toBe('go: ');
    out += restore.transform('_ADD');
    expect(out).toBe('go: ');
    out += restore.transform('RESS_1>');
    out += restore.transform(' done');
    out += restore.flush();
    expect(out).toBe('go: ada@example.com done');
  });
  it('rejoins adjacent tokens when the boundary cuts between them', () => {
    const restore = new RedactionRestoreStream(inputVault());
    let out = restore.transform('<EMAIL_ADDRESS_1><US_S');
    out += restore.transform('SN_1>');
    out += restore.flush();
    expect(out).toBe('ada@example.com123-45-6789');
  });
  it('keeps punctuation glued to the closing bracket through a split', () => {
    const restore = new RedactionRestoreStream(inputVault());
    let out = restore.transform('send <EMAIL_ADDRESS_1>');
    out += restore.transform('. please.');
    out += restore.flush();
    expect(out).toBe('send ada@example.com. please.');
  });
  it('delivers an unknown vault token verbatim even when fragmented', () => {
    const restore = new RedactionRestoreStream(new RedactionTokens());
    let out = restore.transform('x <EMAIL_ADD');
    out += restore.transform('RESS_9> y');
    out += restore.flush();
    expect(out).toBe('x <EMAIL_ADDRESS_9> y');
  });
  it('carries a partial literal split inside its own spelling', () => {
    const restore = new RedactionRestoreStream(inputVault());
    let out = restore.transform('see <EMAIL');
    expect(out).toBe('see ');
    out += restore.transform('_ADDRESS_1> ok');
    out += restore.flush();
    expect(out).toBe('see ada@example.com ok');
  });
  it('passes clean text straight through with an empty flush', () => {
    const restore = new RedactionRestoreStream(inputVault());
    expect(restore.transform('plain prose')).toBe('plain prose');
    expect(restore.transform(' more prose')).toBe(' more prose');
    expect(restore.flush()).toBe('');
    expect(restore.flush()).toBe('');
  });
  it('emits text before the fragment early and loses no suffix on flush', () => {
    const restore = new RedactionRestoreStream(inputVault());
    // The fragment never resumes, but bytes following it are still delivered.
    expect(restore.transform('before <EMAIL_ADDRESS tail-text')).toBe('before ');
    expect(restore.flush()).toBe('<EMAIL_ADDRESS tail-text');
    expect(restore.flush()).toBe('');
  });
  it('restores a complete token before carrying a later fragment in the same chunk', () => {
    const restore = new RedactionRestoreStream(inputVault());
    expect(restore.transform('<EMAIL_ADDRESS_1> then <EMAIL_ADD')).toBe('ada@example.com then ');
    expect(restore.transform('RESS_1>!')).toBe('ada@example.com!');
    expect(restore.flush()).toBe('');
  });
});

describe('redaction token fragment detection', () => {
  it('reports the offset of every dangling fragment shape', () => {
    expect(findRedactionFragment('x <EMAIL_ADDRESS_')).toBe(2);
    expect(findRedactionFragment('x <EMAIL_ADDRESS')).toBe(2);
    expect(findRedactionFragment('x <EMAIL_ADDRESS_1')).toBe(2);
    expect(findRedactionFragment('x <EMAIL_ADD')).toBe(2);
    expect(findRedactionFragment('x <')).toBe(2);
  });
  it('detects fragments blocked by JSON frame characters mid-text', () => {
    expect(findRedactionFragment('data: {"c":"<EMAIL_ADD"}}]}')).toBeGreaterThanOrEqual(0);
  });
  it('ignores complete tokens, HTML-like tags and benign brackets', () => {
    expect(hasDanglingRedactionToken('<EMAIL_ADDRESS_1>')).toBe(false);
    expect(hasDanglingRedactionToken('see <EMAIL_ADDRESS_1> done')).toBe(false);
    expect(hasDanglingRedactionToken('<DIV>html</DIV>')).toBe(false);
    expect(hasDanglingRedactionToken('<span class="x">text</span>')).toBe(false);
    expect(hasDanglingRedactionToken('[1] [data] }}]')).toBe(false);
    // Comparison operators are not label prefixes.
    expect(hasDanglingRedactionToken('a < b and c > d')).toBe(false);
  });
  it('flags a dangling fragment even when a complete token precedes it', () => {
    expect(hasDanglingRedactionToken('<EMAIL_ADDRESS_1> and <EMAIL_ADD')).toBe(true);
  });
});
