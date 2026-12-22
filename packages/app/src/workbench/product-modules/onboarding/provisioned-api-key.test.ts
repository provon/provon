import { afterEach, describe, expect, it } from 'vitest';
import {
  forgetProvisionedApiKeys,
  provisionedApiKeyFor,
  rememberProvisionedApiKey,
} from './provisioned-api-key';

afterEach(() => {
  forgetProvisionedApiKeys();
});

describe('provisioned API key handoff', () => {
  it('keeps the key in memory per project until it is forgotten', () => {
    rememberProvisionedApiKey('project_a', ' sk_provon_demo ');
    rememberProvisionedApiKey('project_b', 'sk_provon_other');
    rememberProvisionedApiKey('project_c', null);

    expect(provisionedApiKeyFor('project_a')).toBe('sk_provon_demo');
    expect(provisionedApiKeyFor('project_b')).toBe('sk_provon_other');
    expect(provisionedApiKeyFor('project_c')).toBeNull();

    forgetProvisionedApiKeys();
    expect(provisionedApiKeyFor('project_a')).toBeNull();
  });
});
