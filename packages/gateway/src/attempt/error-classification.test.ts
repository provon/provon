import { describe, expect, it } from 'vitest';
import { classifyNetworkError, classifyProviderError } from './error-classification.js';

describe('Gateway error classification', () => {
  it('classifies invalid provider credentials as credential invalid', () => {
    const classification = classifyProviderError({
      provider: 'openai',
      status: 401,
      bodyText: JSON.stringify({
        error: {
          type: 'authentication_error',
          code: 'invalid_api_key',
          message: 'Incorrect API key provided.',
        },
      }),
    });

    expect(classification).toMatchObject({
      source: 'provider',
      category: 'auth_invalid',
      code: 'provider.auth_invalid',
      provider: 'openai',
      providerCode: 'invalid_api_key',
      providerType: 'authentication_error',
      targetAvailability: 'invalid',
      targetScope: 'credential',
      retryable: false,
      fallback: true,
      confidence: 'high',
    });
  });

  it('reports free-text credential failures at medium confidence', () => {
    // No 401 and no error code or type: the only evidence is wording inside the
    // message, which is weaker than a provider naming the failure itself.
    const classification = classifyProviderError({
      provider: 'openai-compatible',
      status: 400,
      bodyText: JSON.stringify({ error: { message: 'Invalid API key provided.' } }),
    });

    expect(classification).toMatchObject({
      category: 'auth_invalid',
      targetScope: 'credential',
      confidence: 'medium',
    });
  });

  it('uses Retry-After for provider rate limits', () => {
    const headers = new Headers({ 'retry-after': '3' });
    const classification = classifyProviderError({
      provider: 'anthropic',
      status: 429,
      bodyText: JSON.stringify({
        error: {
          type: 'rate_limit_error',
          message: 'rate limit exceeded',
        },
      }),
      headers,
    });

    expect(classification).toMatchObject({
      category: 'rate_limited',
      targetAvailability: 'rate_limited',
      targetScope: 'credential',
      retryable: true,
      ttlMs: 3_000,
    });
  });

  it('keeps request-shape errors out of target runtime state', () => {
    const classification = classifyProviderError({
      provider: 'openai',
      status: 400,
      bodyText: JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'context_length_exceeded',
          message: 'maximum context length exceeded',
        },
      }),
    });

    expect(classification).toMatchObject({
      category: 'context_length_exceeded',
      targetAvailability: null,
      targetScope: 'request',
      retryable: false,
      fallback: false,
    });
  });

  it('distinguishes an endpoint 404 from an explicit missing-model response', () => {
    expect(
      classifyProviderError({
        provider: 'openai-compatible',
        status: 404,
        bodyText: '404 page not found',
      }),
    ).toMatchObject({
      category: 'endpoint_not_found',
      confidence: 'medium',
    });

    expect(
      classifyProviderError({
        provider: 'openai-compatible',
        status: 404,
        bodyText: JSON.stringify({ error: { message: 'model not found' } }),
      }),
    ).toMatchObject({
      category: 'model_not_found',
      confidence: 'high',
    });

    expect(
      classifyProviderError({
        provider: 'openai-compatible',
        status: 401,
        bodyText: JSON.stringify({
          error: {
            message:
              'requested models [kimi-2.7-code] not found in selected config view source=old_tcc generation=4',
            code: '-1002',
          },
        }),
      }),
    ).toMatchObject({
      category: 'model_not_found',
      confidence: 'high',
    });

    expect(
      classifyProviderError({
        provider: 'openai-compatible',
        status: 404,
        bodyText: JSON.stringify({
          error: {
            message: 'request for model gpt-4o failed because endpoint not found',
          },
        }),
      }),
    ).toMatchObject({
      category: 'endpoint_not_found',
      confidence: 'medium',
    });
  });

  it('classifies Gemini quota exhaustion separately from transient rate limits', () => {
    const classification = classifyProviderError({
      provider: 'gemini',
      status: 429,
      bodyText: JSON.stringify({
        error: {
          status: 'RESOURCE_EXHAUSTED',
          message: 'You exceeded your current quota, check your plan and billing details.',
        },
      }),
    });

    expect(classification).toMatchObject({
      category: 'quota_exhausted',
      targetAvailability: 'exhausted',
      targetScope: 'credential',
      retryable: false,
    });
  });

  it('classifies one positive quota message per declared locale', () => {
    // Declared free-text quota locales: zh, es, fr, ja, ko, de (English is
    // covered by the Gemini 429 case above). Every non-English pattern phrase in
    // QUOTA_PATTERNS below has a direct positive case; free text without a
    // code/type resolves to quota_exhausted at medium confidence.
    const cases: Array<{ lang: string; message: string }> = [
      { lang: 'zh-a', message: '已欠费，请充值后重试。' },
      { lang: 'zh-b', message: '余额不足，请充值后再发起请求。' },
      { lang: 'es-a', message: 'Cuota agotada: actualice su plan de facturación.' },
      { lang: 'es-b', message: 'La cuota excedida impide nuevas solicitudes.' },
      { lang: 'es-c', message: 'Crédito insuficiente para completar la operación.' },
      { lang: 'es-d', message: 'Saldo insuficiente: recargue la cuenta para continuar.' },
      { lang: 'fr-a', message: 'Quota épuisé sur ce compte.' },
      { lang: 'fr-b', message: 'Crédit insuffisant: rechargez le compte.' },
      { lang: 'ja-a', message: '残高不足です。チャージしてください。' },
      { lang: 'ja-b', message: 'クォータを超えました。別のプランをご検討ください。' },
      { lang: 'ja-c', message: '使用量の上限に達しました。' },
      { lang: 'ko-a', message: '할당량을 초과했습니다.' },
      { lang: 'ko-b', message: '잔액이 부족합니다. 충전 후 다시 시도해 주세요.' },
      { lang: 'de-a', message: 'Kontingent erschöpft: bitte plan upgraden.' },
      { lang: 'de-b', message: 'Ihr Guthaben reicht nicht aus, bitte upgraden.' },
    ];

    for (const { lang, message } of cases) {
      const classification = classifyProviderError({
        provider: 'openai-compatible',
        status: 400,
        bodyText: JSON.stringify({ error: { message } }),
      });

      expect(classification, `${lang}: ${message}`).toMatchObject({
        category: 'quota_exhausted',
        targetAvailability: 'exhausted',
        targetScope: 'credential',
        retryable: false,
        fallback: true,
      });
    }
  });

  it('keeps rate-limit free text out of quota_exhausted', () => {
    // Throttle wording without any quota phrase must not be pulled into billing
    // exhaustion. English throttle text still routes to rate_limited, guarding
    // the quota-before-rate-limit branch order; other locales must at least not
    // be marked exhausted.
    const cases: Array<{ lang: string; message: string; expected?: string }> = [
      {
        lang: 'en',
        message: 'Too many requests, slow down and retry later.',
        expected: 'rate_limited',
      },
      { lang: 'zh', message: '请求过于频繁，请稍后再试。' },
      { lang: 'ja', message: 'レート制限中です。しばらく待ってください。' },
      { lang: 'ko', message: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.' },
    ];

    for (const { lang, message, expected } of cases) {
      const classification = classifyProviderError({
        provider: 'openai-compatible',
        status: 400,
        bodyText: JSON.stringify({ error: { message } }),
      });

      expect(classification, `${lang}: ${message}`).not.toMatchObject({
        category: 'quota_exhausted',
        targetAvailability: 'exhausted',
      });
      if (expected) expect(classification.category, `${lang}: ${message}`).toBe(expected);
    }
  });

  it('classifies fetch failures as target-scoped network errors', () => {
    expect(
      classifyNetworkError({
        provider: 'openai',
        message: 'fetch failed',
      }),
    ).toMatchObject({
      source: 'network',
      category: 'network_error',
      code: 'network.network_error',
      targetAvailability: 'quarantined',
      targetScope: 'target',
      retryable: true,
      fallback: true,
    });
  });
});
