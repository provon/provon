import { describe, expect, it } from 'vitest';
import type { GatewayModelOption } from '$lib/gateway/provider-catalog';
import { mergeReviewModelOptions } from './review-model-options';

function option(value: string, status: GatewayModelOption['status']): GatewayModelOption {
  return {
    value,
    provider: value.split('/')[0] ?? '',
    providerLabel: value,
    model: value,
    modelLabel: value,
    iconHref: '/icons/provon.svg',
    status,
    available: status === 'ready',
  };
}

describe('mergeReviewModelOptions', () => {
  it('keeps text and decision models in one picker', () => {
    const merged = mergeReviewModelOptions(
      [option('auto', 'ready'), option('openai/gpt-4o-mini', 'ready')],
      [option('subq/subq-snap-latest', 'ready'), option('liquid/d1.2', 'needs-setup')],
    );
    expect(merged.map((entry) => entry.value)).toEqual([
      'auto',
      'openai/gpt-4o-mini',
      'subq/subq-snap-latest',
      'liquid/d1.2',
    ]);
  });

  it('keeps one entry per route and prefers the better status', () => {
    const merged = mergeReviewModelOptions(
      [option('subq/subq-snap-latest', 'unsupported')],
      [option('subq/subq-snap-latest', 'ready')],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]!.status).toBe('ready');
  });
});
