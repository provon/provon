import { describe, expect, it } from 'vitest';
import { looksLikeMemorySecret, redactMemorySecret } from './memory-secrets.js';

describe('memory secret screening', () => {
  it('flags provider tokens, credentials URLs, private keys and assignments', () => {
    const samples = [
      'Deploy with token ghp_abcdefghijklmnopqrstuvwxyz0123456789 in CI.',
      'The gateway key is sk-proj-abcdefghijklmnopqrstuv123456.',
      'Slack webhook xoxb-1234567890-abcdefghij.',
      'postgres://admin:supersecret@db.internal:5432/app',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
      'api_key="0123456789abcdef"',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
      'Set password=Pa55word123 in the .env file.',
    ];
    for (const sample of samples) {
      expect(looksLikeMemorySecret(sample), sample).toBe(true);
    }
  });

  it('leaves ordinary statements and prose alone', () => {
    const samples = [
      'Always run pnpm test before committing.',
      'Keep token budgets small for the planner model.',
      'Prefer Chinese replies after 2026.',
      'password: rotate the project key monthly',
      'The release workflow runs in dependency order.',
    ];
    for (const sample of samples) {
      expect(looksLikeMemorySecret(sample), sample).toBe(false);
    }
  });

  it('redacts the credential while keeping the surrounding text', () => {
    const redacted = redactMemorySecret(
      'Use key ghp_abcdefghijklmnopqrstuvwxyz0123456789 for the deploy bot.',
    );
    expect(redacted).toContain('[redacted-secret]');
    expect(redacted).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(redacted).toContain('for the deploy bot.');

    expect(redactMemorySecret('api_key="0123456789abcdef"')).toBe('api_key=[redacted-secret]');
  });
});
