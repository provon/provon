import { describe, expect, it } from 'vitest';
import { classifyProviderError } from '../attempt/error-classification.js';
import { InMemoryGatewayTargetStateStore } from './target-state.js';

describe('Gateway target state', () => {
  it('marks a credential as rate limited using Retry-After TTL', async () => {
    const store = new InMemoryGatewayTargetStateStore();
    const ref = runtimeRef();

    await store.recordAttemptOutcome({
      ...ref,
      status: 429,
      errorType: 'openai.rate_limited',
      retryAfterMs: 2_000,
      nowMs: 1_000,
    });

    await expect(store.shouldAttempt({ ...ref, nowMs: 2_000 })).resolves.toMatchObject({
      allowed: false,
      availability: 'rate_limited',
      unavailableUntilMs: 3_000,
    });
    await expect(store.shouldAttempt({ ...ref, nowMs: 3_001 })).resolves.toMatchObject({
      allowed: true,
      availability: 'available',
    });
  });

  it('ignores stale credential invalid state after the credential config changes', async () => {
    const store = new InMemoryGatewayTargetStateStore();
    const ref = runtimeRef({ credentialUpdatedAt: 10 });

    await store.recordAttemptOutcome({
      ...ref,
      status: 401,
      errorType: 'openai.invalid_api_key',
      nowMs: 1_000,
    });

    await expect(store.shouldAttempt({ ...ref, nowMs: 2_000 })).resolves.toMatchObject({
      allowed: false,
      availability: 'invalid',
    });
    await expect(
      store.shouldAttempt({
        ...ref,
        credentialUpdatedAt: 11,
        nowMs: 2_000,
      }),
    ).resolves.toMatchObject({
      allowed: true,
      availability: 'available',
    });
  });

  it('tracks in-flight requests and latency for available targets', async () => {
    const store = new InMemoryGatewayTargetStateStore();
    const ref = runtimeRef();

    await store.recordAttemptStart({ ...ref, nowMs: 1_000 });
    await expect(store.shouldAttempt({ ...ref, nowMs: 1_001 })).resolves.toMatchObject({
      allowed: true,
      snapshot: {
        inFlight: 1,
      },
    });

    await store.recordAttemptOutcome({
      ...ref,
      status: 200,
      latencyMs: 120,
      nowMs: 1_200,
    });

    await expect(store.shouldAttempt({ ...ref, nowMs: 1_201 })).resolves.toMatchObject({
      allowed: true,
      snapshot: {
        availability: 'available',
        inFlight: 0,
        latencyEwmaMs: 120,
        healthStatus: 'healthy',
      },
    });
  });

  it('does not block targets for request-scoped provider errors', async () => {
    const store = new InMemoryGatewayTargetStateStore();
    const ref = runtimeRef();
    const classification = classifyProviderError({
      provider: 'openai',
      status: 400,
      bodyText: JSON.stringify({
        error: {
          code: 'context_length_exceeded',
          message: 'maximum context length exceeded',
        },
      }),
    });

    await store.recordAttemptStart({ ...ref, nowMs: 1_000 });
    await store.recordAttemptOutcome({
      ...ref,
      status: 400,
      errorType: classification?.code,
      errorClassification: classification,
      latencyMs: 42,
      nowMs: 1_042,
    });

    await expect(store.shouldAttempt({ ...ref, nowMs: 1_043 })).resolves.toMatchObject({
      allowed: true,
      availability: 'available',
      snapshot: {
        availability: 'available',
        inFlight: 0,
        healthStatus: 'healthy',
      },
    });
  });

  it('uses structured classification to scope quota exhaustion to a credential', async () => {
    const store = new InMemoryGatewayTargetStateStore();
    const ref = runtimeRef();
    const classification = classifyProviderError({
      provider: 'gemini',
      status: 429,
      bodyText: JSON.stringify({
        error: {
          status: 'RESOURCE_EXHAUSTED',
          message: 'quota exhausted for this API key',
        },
      }),
    });

    await store.recordAttemptOutcome({
      ...ref,
      status: 429,
      errorType: classification?.code,
      errorClassification: classification,
      nowMs: 1_000,
    });

    await expect(store.shouldAttempt({ ...ref, nowMs: 1_001 })).resolves.toMatchObject({
      allowed: false,
      availability: 'exhausted',
      snapshot: {
        credentialId: ref.credentialId,
        reason: 'provider.quota_exhausted',
      },
    });
    await expect(
      store.shouldAttempt({ ...ref, credentialId: 'credential_2', nowMs: 1_001 }),
    ).resolves.toMatchObject({
      allowed: true,
      availability: 'available',
    });
  });
});

function runtimeRef(
  overrides: Partial<Parameters<InMemoryGatewayTargetStateStore['shouldAttempt']>[0]> = {},
) {
  return {
    organizationId: 'org_1',
    projectId: 'project_1',
    provider: 'openai',
    targetId: 'target_1',
    credentialId: 'credential_1',
    targetUpdatedAt: 10,
    credentialUpdatedAt: 10,
    ...overrides,
  };
}
