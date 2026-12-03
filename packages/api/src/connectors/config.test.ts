import { describe, expect, it } from 'vitest';
import { projectConnectorConfig } from './config.js';
describe('projectConnectorConfig', () => {
  it('owns vendor defaults and discards unsupported fields', () => {
    expect(projectConnectorConfig('gitlab', {})).toEqual({
      instanceUrl: 'https://gitlab.com',
      accountName: '',
      defaultNamespace: '',
      defaultProject: '',
    });
    expect(
      projectConnectorConfig('github', {
        accountName: ' Acme ',
        defaultOwner: ' acme ',
        defaultRepo: ' app ',
        token: 'do-not-project',
      }),
    ).toEqual({ accountName: 'Acme', defaultOwner: 'acme', defaultRepo: 'app' });
    expect(projectConnectorConfig('jira', {})).toEqual({
      siteUrl: '',
      defaultProjectKey: '',
      defaultIssueType: '',
    });
    expect(projectConnectorConfig('linear', {})).toEqual({
      workspaceName: '',
      defaultTeamId: '',
      defaultProjectId: '',
    });
    expect(projectConnectorConfig('huggingface', {})).toEqual({ accountName: '', defaultRepo: '' });
  });
  it('rejects non-object configuration instead of silently normalizing it', () => {
    for (const value of [null, [], 'token', 1])
      expect(() => projectConnectorConfig('github', value)).toThrow('JSON object');
  });
});
