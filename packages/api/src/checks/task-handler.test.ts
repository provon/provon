import { describe, expect, it } from 'vitest';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import { CheckInsufficientCreditsError } from './check-rule-service.js';
import { shouldRetryCheckTaskError } from './task-handler.js';

describe('shouldRetryCheckTaskError', () => {
  it('does not retry a missing upstream configuration', () => {
    expect(
      shouldRetryCheckTaskError(
        new GatewayInvokeError('UPSTREAM_NOT_CONFIGURED', 'no upstream configured', 404),
      ),
    ).toBe(false);
  });

  it('settles an insufficient-credits denial as a terminal non-retryable failure', () => {
    expect(shouldRetryCheckTaskError(new CheckInsufficientCreditsError())).toBe(false);
  });

  it('keeps transient and unknown failures retryable', () => {
    expect(
      shouldRetryCheckTaskError(
        new GatewayInvokeError('UPSTREAM_UNAVAILABLE', 'provider unavailable', 503),
      ),
    ).toBe(true);
    expect(shouldRetryCheckTaskError(new Error('socket closed'))).toBe(true);
  });
});
