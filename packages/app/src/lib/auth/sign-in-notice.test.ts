import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuredSignInNotice, parseSignInNotice } from './sign-in-notice';

afterEach(() => vi.unstubAllGlobals());

describe('sign-in notice configuration', () => {
  it.each([undefined, '', '  '])('does not invent public text when unconfigured: %j', (value) => {
    expect(parseSignInNotice(value)).toBeNull();
  });
  it('validates public text without interpreting it as HTML', () => {
    expect(
      parseSignInNotice(
        JSON.stringify({ title: ' Notice ', lines: [' Text ', '<script>bad()</script>'] }),
      ),
    ).toEqual({
      title: 'Notice',
      lines: ['Text', '<script>bad()</script>'],
    });
  });
  it.each([
    'bad',
    'null',
    '[]',
    '{}',
    '{"title":"","lines":["x"]}',
    '{"title":"Notice","lines":[]}',
    '{"title":"Notice","lines":[1]}',
  ])('rejects malformed notices: %s', (value) => {
    expect(() => parseSignInNotice(value)).toThrow(/PROVON_SIGN_IN_NOTICE/);
  });
  it('reads injected public text without identifying a deployment', () => {
    expect(configuredSignInNotice()).toBeNull();
    const notice = { title: 'Notice', lines: ['Public text'] };
    vi.stubGlobal('__PROVON_SIGN_IN_NOTICE__', notice);
    expect(configuredSignInNotice()).toEqual(notice);
  });
});
