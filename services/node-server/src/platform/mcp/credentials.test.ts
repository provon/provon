import { describe, expect, it } from 'vitest';
import { buildOutboundHeaders } from './credentials.js';

describe('buildOutboundHeaders', () => {
  it('injects a resolved bearer header verbatim', () => {
    expect(
      buildOutboundHeaders({
        headerName: 'Authorization',
        headerValue: 'Bearer tok_123',
        credentialIdentity: 'cred_1:1',
      }),
    ).toEqual({ Authorization: 'Bearer tok_123' });
  });

  it('injects a resolved x-api-key header verbatim (no Bearer wrapping)', () => {
    expect(
      buildOutboundHeaders({
        headerName: 'X-Api-Key',
        headerValue: 'key',
        credentialIdentity: 'cred_2:1',
      }),
    ).toEqual({ 'X-Api-Key': 'key' });
  });

  it('emits no headers at all for an anonymous (null) credential', () => {
    // Regression: anonymous upstream calls must never carry an empty
    // Authorization or any auth header.
    expect(buildOutboundHeaders(null)).toEqual({});
  });

  it('rejects an empty header name', () => {
    expect(() =>
      buildOutboundHeaders({ headerName: '  ', headerValue: 'x', credentialIdentity: 'cred_3:1' }),
    ).toThrow();
  });
});
