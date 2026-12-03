import { describe, expect, it } from 'vitest';
import { hashMeteredUsageFactId } from './fact-id.js';

const fact = (
  organizationId: string,
  meter: Parameters<typeof hashMeteredUsageFactId>[0]['meter'],
  meteredObjectId: string,
) => hashMeteredUsageFactId({ organizationId, meter, meteredObjectId });

describe('hashMeteredUsageFactId golden vectors (fixed input)', () => {
  it('reproduces the fixed vectors for ordinary fact triples', () => {
    expect(fact('org_1', 'telemetry_records', 'span-1')).toBe('mtus3unb0qwi1x72j');
    expect(fact('org_1', 'diagnosis_runs', 'analysis_1')).toBe('mtus37frzlzo69i8h');
    expect(fact('org_1', 'model_tokens', 'inference_1')).toBe('mtus2djpxtxa41fwg');
  });

  it('absorbs multibyte scripts (CJK, kana, Hangul, Arabic, accented letters, emoji) with fixed vectors', () => {
    expect(fact('org-测试', 'telemetry_records', 'span-测试')).toBe('mtus37y6co64oyuyt');
    expect(fact('café-org', 'gateway_requests', 'café-source')).toBe('mtus1515z8w3rcz7j');
    expect(fact('org_1', 'telemetry_records', '😀')).toBe('mtus3ivheja0j1lo4');
    expect(fact('org-日本語', 'telemetry_records', 'span-ソース')).toBe('mtus2ikzauy82lnl4');
    expect(fact('org-한국어', 'diagnosis_runs', '원본-대화')).toBe('mtus22idjf6a0dv6o');
    expect(fact('org-مرحبا', 'gateway_requests', 'مصدر-ملف')).toBe('mtus0ea2xrmst0i8u');
    expect(fact('café-ño-ê', 'model_tokens', 'naïve-cafétéria')).toBe('mtus3bp9pkyjnj48k');
  });

  it('keeps fixed vectors for empty-string parts', () => {
    expect(fact('org_1', 'telemetry_records', '')).toBe('mtus27qe3wy4k3hcl');
    expect(fact('', 'telemetry_records', 'span-1')).toBe('mtus28xntwv6jxvo1');
    expect(fact('', 'telemetry_records', '')).toBe('mtus0n6jbeb74t68r');
  });

  it('JSON encoding defines part boundaries: different splits stay distinct', () => {
    const abEmpty = fact('ab', 'telemetry_records', '');
    const aB = fact('a', 'telemetry_records', 'b');
    const aEmpty = fact('a', 'telemetry_records', '');
    expect(abEmpty).toBe('mtus39bzirp7ifv82');
    expect(aB).toBe('mtus3q4dp9jako35e');
    expect(aEmpty).toBe('mtus1rvogc4muaq9e');
    expect(new Set([abEmpty, aB, aEmpty]).size).toBe(3);
  });

  it('U+00FF cannot forge a part boundary: swapping the two side positions changes the value', () => {
    expect(fact('aÿ', 'telemetry_records', 'b')).toBe('mtus2qp1idmzyht5t');
    expect(fact('a', 'telemetry_records', 'ÿb')).toBe('mtus18xixjkcvizj3');
    expect(fact('aÿ', 'telemetry_records', 'b')).not.toBe(fact('a', 'telemetry_records', 'ÿb'));
  });

  it('keeps the vector stable for a long metered object id', () => {
    expect(fact('org_1', 'telemetry_records', 'source-id-with-many-segments-0123456789')).toBe(
      'mtus036syi8c872yy',
    );
  });
});

describe('hashMeteredUsageFactId mechanism invariants', () => {
  it('is stable for the same triple, uses the fixed prefix and a 13-character base36 digest', () => {
    const key = {
      organizationId: 'org_1',
      meter: 'telemetry_records' as const,
      meteredObjectId: 'span-1',
    };
    const first = hashMeteredUsageFactId(key);
    expect(hashMeteredUsageFactId(key)).toBe(first);
    expect(first.startsWith('mtus')).toBe(true);
    expect(first.slice(4)).toHaveLength(13);
    expect(first.slice(4)).toMatch(/^[0-9a-z]{13}$/);
  });

  it('is order-sensitive: swapping organizationId and meteredObjectId yields a different value', () => {
    const ordered = fact('org_1', 'telemetry_records', 'span-1');
    const swapped = fact('span-1', 'telemetry_records', 'org_1');
    expect(swapped).toBe('mtus3uf7lrcv9vrmj');
    expect(ordered).not.toBe(swapped);
  });

  it('changes the fact id when any single part changes', () => {
    const base = fact('org_1', 'telemetry_records', 'span-1');
    expect(fact('org_2', 'telemetry_records', 'span-1')).not.toBe(base);
    expect(fact('org_1', 'model_tokens', 'span-1')).not.toBe(base);
    expect(fact('org_1', 'telemetry_records', 'span-2')).not.toBe(base);
  });

  it('is sensitive to codepoint order: distinct CJK sequences differ; a lone surrogate differs from the full codepoint', () => {
    expect(fact('测试', 'telemetry_records', 'src')).not.toBe(
      fact('试测', 'telemetry_records', 'src'),
    );
    expect(fact('😀', 'telemetry_records', 'src')).toBe('mtus35tdwsnccnaxw');
    expect(fact('\ud83d', 'telemetry_records', 'src')).toBe('mtus1gy66aampn9yt');
    expect(fact('😀', 'telemetry_records', 'src')).not.toBe(
      fact('\ud83d', 'telemetry_records', 'src'),
    );
  });

  it('keeps reversed Hangul sequences distinct as fixed vectors', () => {
    expect(fact('안녕', 'telemetry_records', 'src')).toBe('mtus0apmpdocny73e');
    expect(fact('녕안', 'telemetry_records', 'src')).toBe('mtus16gd8tr11h1us');
    expect(fact('안녕', 'telemetry_records', 'src')).not.toBe(
      fact('녕안', 'telemetry_records', 'src'),
    );
  });
});
