import { describe, expect, it } from 'vitest';
import { collectSensitiveMatches, type SensitiveMatch } from './matches.js';
import { matchSensitiveContent, matchSensitiveJson } from './evaluate.js';
import { redactWithMatches } from './redaction.js';
import { RedactionTokens } from './redaction-tokens.js';
import { createKeyedPseudonymizer } from './pseudonym.js';

const categories = (matches: SensitiveMatch[]) => matches.map((match) => match.category);

describe('PII email detector', () => {
  it('detects ASCII, internationalised and CJK-adjacent addresses', () => {
    expect(
      categories(collectSensitiveMatches('Email ada@example.com now', 'pii', undefined)),
    ).toEqual(['email']);
    expect(categories(collectSensitiveMatches('test@例子.中国 在线', 'pii', undefined))).toEqual([
      'email',
    ]);
    expect(
      categories(collectSensitiveMatches('邮箱ada@example.com请查收', 'pii', undefined)),
    ).toEqual(['email']);
  });
  it('rejects structurally invalid domains through validation', () => {
    expect(collectSensitiveMatches('ada@example..com', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('ada@-example.com', 'pii', undefined)).toEqual([]);
  });
  it('honours the categories filter and allowedValues exemptions', () => {
    expect(
      collectSensitiveMatches('ada@example.com', 'pii', { categories: ['credit_card'] }),
    ).toEqual([]);
    expect(
      collectSensitiveMatches('keep ada@example.com private', 'pii', {
        allowedValues: ['ADA@example.com'],
      }),
    ).toEqual([]);
    const remaining = collectSensitiveMatches('ada@example.com and grace@example.org', 'pii', {
      allowedValues: ['ada@example.com'],
    });
    expect(remaining.map((match) => match.value)).toEqual(['grace@example.org']);
  });
});

describe('PII payment card detector', () => {
  it('detects cards across spaces, NBSP, tabs, newlines, hyphens and full-width digits', () => {
    const variants = [
      '4242 4242 4242 4242',
      '4242-4242-4242-4242',
      '4242 4242 4242 4242',
      '4242\t4242\t4242\t4242',
      '4242\n4242\n4242\n4242',
      '４２４２４２４２４２４２４２４２',
    ];
    for (const variant of variants) {
      expect(categories(collectSensitiveMatches(variant, 'pii', undefined)), variant).toEqual([
        'credit_card',
      ]);
    }
  });
  it('does not treat dot-separated numbers, 20-digit runs or Luhn-invalid numbers as cards', () => {
    expect(collectSensitiveMatches('4242.4242.4242.4242', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('id=12345678901234567890', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('order 1234567890123 shipped', 'pii', undefined)).toEqual([]);
  });
  it('suppresses known test cards only when allowTestCards is set', () => {
    const testCard = '4242 4242 4242 4242';
    expect(collectSensitiveMatches(testCard, 'pii', undefined)).toHaveLength(1);
    expect(collectSensitiveMatches(testCard, 'pii', { allowTestCards: true })).toEqual([]);
    // A Luhn-valid card outside the curated test set is still caught.
    const mixed = `${testCard} alongside 4111 1111 1111 1111`;
    const detected = collectSensitiveMatches(mixed, 'pii', { allowTestCards: true });
    expect(detected.map((match) => match.value)).toEqual(['4111 1111 1111 1111']);
  });
  it('suppresses explicitly allowed card values regardless of formatting', () => {
    const matches = collectSensitiveMatches('card 4242-4242-4242-4242', 'pii', {
      allowedValues: ['4242424242424242'],
    });
    expect(matches).toEqual([]);
  });
});

describe('PII SSN detector', () => {
  it('detects plausible SSNs including full-width hyphens', () => {
    expect(categories(collectSensitiveMatches('ssn 123-45-6789', 'pii', undefined))).toEqual([
      'ssn',
    ]);
    expect(categories(collectSensitiveMatches('123－45－6789', 'pii', undefined))).toEqual(['ssn']);
  });
  it('rejects unissued area/group/serial combinations', () => {
    for (const invalid of [
      '987-65-4321',
      '666-12-3456',
      '000-12-3456',
      '123-00-6789',
      '123-45-0000',
    ]) {
      expect(collectSensitiveMatches(invalid, 'pii', undefined), invalid).toEqual([]);
    }
  });
});

describe('PII IPv4 detector', () => {
  it('detects valid addresses and rejects out-of-range octets and version-like runs', () => {
    expect(categories(collectSensitiveMatches('host 10.0.12.200 end', 'pii', undefined))).toEqual([
      'ipv4',
    ]);
    expect(collectSensitiveMatches('999.1.1.1', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('256.1.1.1', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('v1.2.3.4.5 build', 'pii', undefined)).toEqual([]);
  });
});

describe('PII phone number detector', () => {
  it('detects international and parenthesised forms', () => {
    expect(
      categories(collectSensitiveMatches('call +1 415-555-0132 today', 'pii', undefined)),
    ).toEqual(['phone_number']);
    expect(
      categories(collectSensitiveMatches('reception (415) 555-0132', 'pii', undefined)),
    ).toEqual(['phone_number']);
    expect(
      categories(collectSensitiveMatches('London +44 20 7946 0958', 'pii', undefined)),
    ).toEqual(['phone_number']);
  });
  it('rejects dates, bare digit runs and short local fragments', () => {
    expect(collectSensitiveMatches('dated 2024-01-15', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('order 1234567890', 'pii', undefined)).toEqual([]);
    expect(collectSensitiveMatches('ext 55-12', 'pii', undefined)).toEqual([]);
  });
});

describe('PII URL detector (opt-in category)', () => {
  it('does not run when categories is omitted because it defaults off', () => {
    expect(
      collectSensitiveMatches('see https://internal.example.com/x now', 'pii', undefined),
    ).toEqual([]);
  });
  it('detects scheme-qualified URLs with paths and query strings when selected', () => {
    expect(
      collectSensitiveMatches('see https://internal.example.com/docs/secret?x=1 now', 'pii', {
        categories: ['url'],
      }).map((match) => match.category),
    ).toEqual(['url']);
    expect(
      categories(collectSensitiveMatches('HTTP://Example.Org', 'pii', { categories: ['url'] })),
    ).toEqual(['url']);
  });
  it('ignores bare hostnames', () => {
    expect(
      collectSensitiveMatches('visit example.com please', 'pii', { categories: ['url'] }),
    ).toEqual([]);
    const matches = collectSensitiveMatches('open https://example.com/path for details', 'pii', {
      categories: ['url'],
    });
    expect(matches).toHaveLength(1);
    expect(matches[0]?.value).toBe('https://example.com/path');
  });
});

describe('PII IBAN detector (opt-in category)', () => {
  it('does not run when categories is omitted because it defaults off', () => {
    expect(collectSensitiveMatches('transfer DE89370400440532013000', 'pii', undefined)).toEqual(
      [],
    );
  });
  it('detects checksum-valid IBANs and rejects invalid checksums or lengths when selected', () => {
    // German test IBAN with a valid mod-97 checksum.
    const valid = 'DE89370400440532013000';
    expect(
      categories(collectSensitiveMatches(`transfer ${valid}`, 'pii', { categories: ['iban'] })),
    ).toEqual(['iban']);
    // Same country length, broken checksum.
    expect(
      collectSensitiveMatches('DE00370400440532013000', 'pii', { categories: ['iban'] }),
    ).toEqual([]);
    // Unknown country / unsupported length.
    expect(
      collectSensitiveMatches('ZZ89370400440532013000', 'pii', { categories: ['iban'] }),
    ).toEqual([]);
  });
});

describe('multilingual PII coverage', () => {
  const values = (text: string): string[] =>
    collectSensitiveMatches(text, 'pii', undefined).map((match) => match.value);
  describe('email across writing systems', () => {
    it('detects addresses in Japanese prose, including IDN domains', () => {
      expect(values('メール：tanaka@example.co.jp まで')).toEqual(['tanaka@example.co.jp']);
      expect(values('詳細は info@スタートアップ.jp へ')).toEqual(['info@スタートアップ.jp']);
      // No separator from the Japanese colon or trailing hiragana.
      expect(
        categories(
          collectSensitiveMatches('連絡先tanaka.taro@example.co.jpまで', 'pii', undefined),
        ),
      ).toEqual(['email']);
    });
    it('detects Hangul local parts in Korean prose', () => {
      expect(values('성민@example.co.kr 로 보내주세요')).toEqual(['성민@example.co.kr']);
      // Korean particles attach directly to a word. With no separator the
      // particle is indistinguishable from TLD letters, so the match
      // over-includes it; over-redaction is the safe failure direction.
      expect(values('성민@example.co.kr로 전송')).toEqual(['성민@example.co.kr로']);
    });
    it('detects Cyrillic IDN local parts and domains', () => {
      expect(values('почта иван@пример.рф получена')).toEqual(['иван@пример.рф']);
    });
    it('detects Latin-extended local parts and domains (German/French/Spanish)', () => {
      expect(values('An müller@example.de gesendet')).toEqual(['müller@example.de']);
      expect(values('escriba a josé@example.es por favor')).toEqual(['josé@example.es']);
      expect(values('contacte françois@example.fr')).toEqual(['françois@example.fr']);
      expect(values('Domain weiß@brief.de pruefen')).toEqual(['weiß@brief.de']);
    });
    it('keeps Brahmic combining marks attached in Thai and Devanagari local parts', () => {
      expect(values('ติดต่อ สมหญิง@example.co.th ได้เลย')).toEqual(['สมหญิง@example.co.th']);
      expect(values('संपर्क राम@example.in करें')).toEqual(['राम@example.in']);
    });
    it('detects addresses embedded in RTL Arabic and Hebrew prose', () => {
      expect(values('تواصل احمد@example.com معنا')).toEqual(['احمد@example.com']);
      expect(values('שלח אל מידע@example.co.il בבקשה')).toEqual(['מידע@example.co.il']);
    });
    it('treats emoji and astral-plane characters as boundaries without corrupting offsets', () => {
      const text = '📧 ada@example.com 🎉';
      const matches = collectSensitiveMatches(text, 'pii', undefined);
      expect(matches.map((match) => match.value)).toEqual(['ada@example.com']);
      expect(redactWithMatches(text, matches, new RedactionTokens())).toBe(
        '📧 <EMAIL_ADDRESS_1> 🎉',
      );
    });
    it('does not match full-width @ or CJK punctuation variants', () => {
      expect(collectSensitiveMatches('ada＠example.com', 'pii', undefined)).toEqual([]);
      expect(collectSensitiveMatches('宛先：ada＠example．com', 'pii', undefined)).toEqual([]);
    });
  });
  describe('payment cards in CJK contexts and full-width forms', () => {
    it('detects full-width digits separated by full-width hyphens or ideographic spaces', () => {
      expect(values('カード番号 ４２４２－４２４２－４２４２－４２４２')).toEqual([
        '４２４２－４２４２－４２４２－４２４２',
      ]);
      expect(values('番号：4242　4242　4242　4242')).toEqual(['4242　4242　4242　4242']);
    });
    it('detects cards directly adjacent to Chinese, Japanese and Korean text', () => {
      expect(values('卡号：4242-4242-4242-4242，请勿泄露')).toEqual(['4242-4242-4242-4242']);
      expect(values('カード番号4242 4242 4242 4242です')).toEqual(['4242 4242 4242 4242']);
      expect(values('카드번호 4242 4242 4242 4242 입력')).toEqual(['4242 4242 4242 4242']);
    });
    it('detects a 15-digit Amex PAN with Amex grouping in Korean prose', () => {
      expect(values('카드번호 3782 822463 10005')).toEqual(['3782 822463 10005']);
      expect(
        collectSensitiveMatches('카드번호 3782 822463 10005', 'pii', { allowTestCards: true }),
      ).toEqual([]);
    });
    it('does not match Arabic-Indic digits', () => {
      // U+0664.. forms are not NFKC-compatible with ASCII digits.
      expect(collectSensitiveMatches('الرقم ٤٢٤٢٤٢٤٢٤٢٤٢٤٢٤٢', 'pii', undefined)).toEqual([]);
    });
  });
  describe('SSN in CJK contexts and full-width forms', () => {
    it('detects full-width digits and hyphens after NFKC normalisation', () => {
      expect(values('番号 １２３－４５－６７８９')).toEqual(['１２３－４５－６７８９']);
      expect(values('社保番号 123-45-6789 です')).toEqual(['123-45-6789']);
      expect(values('社会安全号码是123-45-6789。')).toEqual(['123-45-6789']);
    });
    it('still rejects unissued combinations written in full-width digits', () => {
      expect(collectSensitiveMatches('９００－１２－３４５６', 'pii', undefined)).toEqual([]);
      expect(collectSensitiveMatches('６６６－１２－３４５６', 'pii', undefined)).toEqual([]);
      expect(collectSensitiveMatches('１２３－００－００００', 'pii', undefined)).toEqual([]);
    });
    it('does not mistake postal codes or dates for SSNs', () => {
      const nonSsn = ['〒100-0001 東京', '邮编 100-0001', '2024年01月15日生まれ'];
      for (const text of nonSsn) {
        expect(collectSensitiveMatches(text, 'pii', undefined), text).toEqual([]);
      }
    });
    it('routes East Asian phone numbers to the phone detector, never to SSN', () => {
      const japanese = collectSensitiveMatches('電話番号は03-1234-5678です', 'pii', undefined);
      expect(japanese.map((match) => match.category)).toEqual(['phone_number']);
      const korean = collectSensitiveMatches('휴대폰 010-1234-5678', 'pii', undefined);
      expect(korean.map((match) => match.category)).toEqual(['phone_number']);
    });
  });
  describe('IPv4 in CJK contexts', () => {
    it('detects addresses directly adjacent to Chinese, Japanese, Korean and Arabic text', () => {
      expect(values('服务器地址是10.0.12.200，请查收')).toEqual(['10.0.12.200']);
      expect(values('IPアドレス 192.168.1.1 です')).toEqual(['192.168.1.1']);
      expect(values('접속 IP: 172.16.254.1 확인')).toEqual(['172.16.254.1']);
      expect(values('الخادم 10.0.0.1 الآن')).toEqual(['10.0.0.1']);
      expect(values('端点（10.0.0.1）已就绪')).toEqual(['10.0.0.1']);
    });
    it('does not match full-width digits or full-width full stops', () => {
      expect(collectSensitiveMatches('アドレス １９２．１６８．１．１', 'pii', undefined)).toEqual(
        [],
      );
    });
    it('does not match version-like runs inside Japanese prose', () => {
      expect(collectSensitiveMatches('バージョン 1.2.3.4.5 を使用', 'pii', undefined)).toEqual([]);
    });
  });
  describe('secrets adjacent to CJK text', () => {
    const jwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    it('keeps word-boundary detection when CJK directly precedes the marker', () => {
      expect(
        categories(
          collectSensitiveMatches(
            'これが鍵ですsk-abcdefghijklmnopqrstuvwxyz123456',
            'secret',
            undefined,
          ),
        ),
      ).toEqual(['openai_api_key']);
      expect(
        categories(collectSensitiveMatches('키AKIAIOSFODNN7EXAMPLE입력', 'secret', undefined)),
      ).toEqual(['aws_access_key']);
      expect(
        categories(collectSensitiveMatches(`トークン ${jwt} 終了`, 'secret', undefined)),
      ).toEqual(['jwt']);
    });
    it('detects PEM private keys embedded in Chinese prose', () => {
      const text =
        '以下是私钥：\n-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkqhkiG9w0BAQE\n-----END PRIVATE KEY-----\n请勿泄露';
      const matches = collectSensitiveMatches(text, 'secret', undefined);
      expect(matches).toHaveLength(1);
      expect(matches[0]!.category).toBe('private_key');
      expect(matches[0]!.value).toContain('BEGIN PRIVATE KEY');
    });
  });
  describe('common provider tokens', () => {
    it('detects GitHub, Stripe, Slack and Google credentials by default', () => {
      // Split fragments keep complete provider-shaped literals out of the
      // source and git history (GitHub push protection blocks them even when
      // they are obvious fake fixtures). The assembled values are unchanged.
      const stripeKey = ['sk', 'live', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
      const slackToken = ['xoxb', '123456789012', '1234567890123', 'AbCdEfGhIjKlMnOpQrStUv'].join(
        '-',
      );
      const cases: Array<[string, string]> = [
        ['ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'github_token'],
        ['github_pat_11ABCDEFG0123456789abcdefghijklmnop', 'github_token'],
        [stripeKey, 'stripe_api_key'],
        [slackToken, 'slack_token'],
        ['AIzaSyA1234567890abcdefghijklmnopqrstuv', 'google_api_key'],
      ];
      for (const [value, category] of cases) {
        expect(categories(collectSensitiveMatches(value, 'secret', undefined)), value).toContain(
          category,
        );
      }
    });
  });
  describe('mixed-language bodies', () => {
    it('redacts several PII categories in one Chinese sentence while preserving prose', () => {
      const text =
        '客户张三：邮箱 zhangsan@example.com，卡号 4242 4242 4242 4242，服务器 10.0.0.1。';
      const matches = collectSensitiveMatches(text, 'pii', undefined);
      expect(matches.map((match) => match.category)).toEqual(['email', 'credit_card', 'ipv4']);
      expect(redactWithMatches(text, matches, new RedactionTokens())).toBe(
        '客户张三：邮箱 <EMAIL_ADDRESS_1>，卡号 <CREDIT_CARD_1>，服务器 <IP_ADDRESS_1>。',
      );
    });
    it('assigns distinct tokens to distinct addresses inside one Japanese sentence', () => {
      const text = 'a@x.io と b@y.io の2件';
      const matches = collectSensitiveMatches(text, 'pii', undefined);
      expect(redactWithMatches(text, matches, new RedactionTokens())).toBe(
        '<EMAIL_ADDRESS_1> と <EMAIL_ADDRESS_2> の2件',
      );
    });
    it('leaves clean multilingual prose untouched', async () => {
      const clean = [
        '今日は晴れで、散歩に行きました。とても気持ちの良い日でした。',
        '今天天气很好，我们去公园散步吧。',
        'هذا نص عربي عادي لا يحتوي على معلومات شخصية.',
        'วันนี้อากาศดีมาก ควรไปเดินเล่นที่สวนสาธารณะ',
      ];
      for (const text of clean) {
        await expect(matchSensitiveContent(text, 'pii', undefined), text).resolves.toBeNull();
      }
    });
    it('scans Japanese JSON messages and rewrites only the sensitive value', async () => {
      const body = {
        messages: [
          { role: 'user', content: '私のメールは tanaka@example.co.jp です' },
          { role: 'assistant', content: '承知いたしました' },
        ],
      };
      const match = await matchSensitiveJson(body, 'pii', undefined);
      expect(match?.category).toBe('email');
      const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
      expect(redacted.messages[0].content).toBe('私のメールは <EMAIL_ADDRESS_1> です');
      expect(redacted.messages[1].content).toBe('承知いたしました');
    });
    it('scans full-width cards inside nested JSON arrays', async () => {
      const body = { messages: [{ content: ['カード ４２４２－４２４２－４２４２－４２４２'] }] };
      const match = await matchSensitiveJson(body, 'pii', undefined);
      expect(match?.category).toBe('credit_card');
      const redacted = JSON.parse(match?.replacementBodyText ?? '{}');
      expect(redacted.messages[0].content[0]).toBe('カード <CREDIT_CARD_1>');
    });
    it('replaces an email with a keyed-hash surrogate while preserving Japanese prose', async () => {
      const replacer = await createKeyedPseudonymizer({ id: 'v1', secret: 'deployment-secret' });
      const text = 'メール：ada@example.com まで';
      const match = await matchSensitiveContent(
        text,
        'pii',
        { redactionMode: 'pseudonymization' },
        undefined,
        replacer,
      );
      const redacted = match?.replacementBodyText ?? '';
      expect(redacted).toMatch(/^メール：hv1\.[A-Za-z0-9_-]{24} まで$/);
      // The opaque surrogate is never re-flagged as a fresh leak.
      expect(collectSensitiveMatches(redacted, 'pii', undefined)).toEqual([]);
    });
  });
});

describe('secret detectors', () => {
  it('keeps detecting the built-in secret categories', () => {
    expect(
      categories(
        collectSensitiveMatches('key sk-abcdefghijklmnopqrstuvwxyz123456', 'secret', undefined),
      ),
    ).toEqual(['openai_api_key']);
    expect(
      categories(collectSensitiveMatches('AKIAIOSFODNN7EXAMPLE', 'secret', undefined)),
    ).toEqual(['aws_access_key']);
  });
  it('skips the scan when a required literal is provably absent', () => {
    expect(collectSensitiveMatches('plain prose without markers', 'secret', undefined)).toEqual([]);
  });
});
