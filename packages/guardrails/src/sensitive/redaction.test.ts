import { describe, expect, it } from 'vitest';
import { assertSensitiveUnmask, sensitiveUnmaskEnabled } from './config.js';
import { collectSensitiveMatches } from './matches.js';
import { redactWithMatches } from './redaction.js';
import {
  RedactionRestoreStream,
  RedactionTokens,
  hasDanglingRedactionToken,
} from './redaction-tokens.js';

describe('raw text redaction', () => {
  it('assigns one stable pseudonym per distinct value and numbers per category', () => {
    const text = 'tell ada@example.com and grace@example.org, then ada@example.com again';
    const matches = collectSensitiveMatches(text, 'pii', undefined);
    const tokens = new RedactionTokens();
    expect(redactWithMatches(text, matches, tokens)).toBe(
      'tell <EMAIL_ADDRESS_1> and <EMAIL_ADDRESS_2>, then <EMAIL_ADDRESS_1> again',
    );
  });
  it('keeps numbering independent across categories', () => {
    const text = 'ada@example.com paid with 4242 4242 4242 4242';
    const matches = collectSensitiveMatches(text, 'pii', undefined);
    const redacted = redactWithMatches(text, matches, new RedactionTokens());
    expect(redacted).toContain('<EMAIL_ADDRESS_1>');
    expect(redacted).toContain('<CREDIT_CARD_1>');
  });
  it('redacts multiple non-overlapping matches right to left', () => {
    const text = 'a@x.io and b@x.io';
    const matches = collectSensitiveMatches(text, 'pii', undefined);
    expect(redactWithMatches(text, matches, new RedactionTokens())).toBe(
      '<EMAIL_ADDRESS_1> and <EMAIL_ADDRESS_2>',
    );
  });
});

describe('exchange vault provenance and unmasking', () => {
  it('restores only caller-submitted (input) values and leaves model-produced tokens masked', () => {
    const vault = new RedactionTokens();
    const inputMatches = collectSensitiveMatches('reach ada@example.com', 'pii', undefined);
    redactWithMatches('reach ada@example.com', inputMatches, vault, 'input');
    expect(vault.hasRestorableValues).toBe(true);
    expect(vault.restore('echo <EMAIL_ADDRESS_1> back')).toBe('echo ada@example.com back');
    // A value the model produced gets output provenance and its own number.
    const outputMatches = collectSensitiveMatches(
      'model leaked grace@example.org',
      'pii',
      undefined,
    );
    redactWithMatches('model leaked grace@example.org', outputMatches, vault, 'output');
    const redacted = 'input <EMAIL_ADDRESS_1> output <EMAIL_ADDRESS_2>';
    expect(vault.restore(redacted)).toBe('input ada@example.com output <EMAIL_ADDRESS_2>');
  });
  it('upgrades an earlier output entry to restorable when the same value arrives on input', () => {
    const vault = new RedactionTokens();
    const output = collectSensitiveMatches('ada@example.com', 'pii', undefined);
    redactWithMatches('ada@example.com', output, vault, 'output');
    expect(vault.restore('<EMAIL_ADDRESS_1>')).toBe('<EMAIL_ADDRESS_1>');
    const input = collectSensitiveMatches('ada@example.com', 'pii', undefined);
    redactWithMatches('ada@example.com', input, vault, 'input');
    expect(vault.restore('<EMAIL_ADDRESS_1>')).toBe('ada@example.com');
  });
  it('leaves unknown tokens and non-restorable vaults untouched', () => {
    const empty = new RedactionTokens();
    expect(empty.restore('keep <EMAIL_ADDRESS_1> as is')).toBe('keep <EMAIL_ADDRESS_1> as is');
    const vault = new RedactionTokens();
    const matches = collectSensitiveMatches('ada@example.com', 'pii', undefined);
    redactWithMatches('ada@example.com', matches, vault, 'input');
    expect(vault.restore('foreign <US_SSN_9> token')).toBe('foreign <US_SSN_9> token');
  });
  it('reassembles a redaction token split across stream chunks via the restore stream', () => {
    const vault = new RedactionTokens();
    const matches = collectSensitiveMatches('ada@example.com', 'pii', undefined);
    redactWithMatches('ada@example.com', matches, vault, 'input');
    const restore = new RedactionRestoreStream(vault);
    expect(restore.transform('reply <EMAIL_ADD')).toBe('reply ');
    expect(restore.transform('RESS_1> now')).toBe('ada@example.com now');
    expect(restore.flush()).toBe('');
  });
  it('detects dangling token prefixes without confusing JSON brackets', () => {
    expect(hasDanglingRedactionToken('data: {"content":"Send to <EMAIL_ADD"}}]}\n\n')).toBe(true);
    expect(hasDanglingRedactionToken('data: {"content":"all clean"}}]}\n\n')).toBe(false);
    expect(hasDanglingRedactionToken('text <EMAIL_ADDRESS_1> done')).toBe(false);
  });
  it('delivers a dangling tail on flush without inventing a value', () => {
    const vault = new RedactionTokens();
    const matches = collectSensitiveMatches('ada@example.com', 'pii', undefined);
    redactWithMatches('ada@example.com', matches, vault, 'input');
    const restore = new RedactionRestoreStream(vault);
    expect(restore.transform('broken <EMAIL')).toBe('broken ');
    expect(restore.flush()).toBe('<EMAIL');
  });
  it('defaults unmask to enabled and rejects non-boolean settings', () => {
    expect(sensitiveUnmaskEnabled(undefined)).toBe(true);
    expect(sensitiveUnmaskEnabled({})).toBe(true);
    expect(sensitiveUnmaskEnabled({ unmask: true })).toBe(true);
    expect(sensitiveUnmaskEnabled({ unmask: false })).toBe(false);
    expect(() => assertSensitiveUnmask(undefined)).not.toThrow();
    expect(() => assertSensitiveUnmask({ unmask: 'yes' })).toThrow(/unmask must be a boolean/);
  });
});

describe('redactWithMatches edge cases', () => {
  it('returns the text untouched when there are no matches and assigns nothing', () => {
    const tokens = new RedactionTokens();
    expect(redactWithMatches('clean text', [], tokens)).toBe('clean text');
    expect(tokens.hasRestorableValues).toBe(false);
  });
  it('splices correctly when matches are supplied out of order', () => {
    const text = 'a@x.io then b@x.io';
    const matches = collectSensitiveMatches(text, 'pii', undefined);
    const shuffled = [matches[1]!, matches[0]!];
    expect(redactWithMatches(text, shuffled, new RedactionTokens())).toBe(
      '<EMAIL_ADDRESS_1> then <EMAIL_ADDRESS_2>',
    );
  });
  it('keeps surrogate-pair emoji intact around replacements', () => {
    const text = '🎉 a@x.io 🚀 b@y.io 🎊';
    const matches = collectSensitiveMatches(text, 'pii', undefined);
    expect(redactWithMatches(text, matches, new RedactionTokens())).toBe(
      '🎉 <EMAIL_ADDRESS_1> 🚀 <EMAIL_ADDRESS_2> 🎊',
    );
  });
  it('stays correct when replacements shrink and stretch the same text', () => {
    // A 16-digit PAN is shorter than its token; an email is longer than a short card run.
    const text = 'mail a@x.io card 4242 4242 4242 4242 end';
    const matches = collectSensitiveMatches(text, 'pii', undefined);
    expect(redactWithMatches(text, matches, new RedactionTokens())).toBe(
      'mail <EMAIL_ADDRESS_1> card <CREDIT_CARD_1> end',
    );
  });
});
