import { describe, expect, it } from 'vitest';
import { GatewayInvokeError } from '../gateway/invoke-error.js';
import { DiagnosisInsufficientCreditsError } from './diagnostic-rule-service.js';
import { shouldRetryDiagnosticTaskError } from './task-handler.js';

describe('shouldRetryDiagnosticTaskError', () => {
  it('does not retry a missing upstream configuration', () => {
    expect(
      shouldRetryDiagnosticTaskError(
        new GatewayInvokeError('UPSTREAM_NOT_CONFIGURED', 'no upstream configured', 404),
      ),
    ).toBe(false);
  });

  it('settles an insufficient-credits denial as a terminal non-retryable failure', () => {
    expect(shouldRetryDiagnosticTaskError(new DiagnosisInsufficientCreditsError())).toBe(false);
  });

  it('keeps transient and unknown failures retryable', () => {
    expect(
      shouldRetryDiagnosticTaskError(
        new GatewayInvokeError('UPSTREAM_UNAVAILABLE', 'provider unavailable', 503),
      ),
    ).toBe(true);
    expect(shouldRetryDiagnosticTaskError(new Error('socket closed'))).toBe(true);
  });
});
