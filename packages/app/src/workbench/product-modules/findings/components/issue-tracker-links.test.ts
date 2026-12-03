import { describe, expect, it } from 'vitest';
import type { ProjectConnectorRecord } from '@provon/api/connectors/types';
import { issueTrackerTarget } from './issue-tracker-links';

function connector(
  kind: ProjectConnectorRecord['kind'],
  config: Record<string, string>,
): Pick<ProjectConnectorRecord, 'kind' | 'config'> {
  return { kind, config: config as unknown as ProjectConnectorRecord['config'] };
}

describe('issueTrackerTarget', () => {
  it('links GitHub to the repair-labelled issues of the default repo', () => {
    expect(
      issueTrackerTarget(
        connector('github', { accountName: '', defaultOwner: 'provon', defaultRepo: 'agent' }),
      ),
    ).toEqual({
      destination: 'provon/agent',
      issuesUrl: 'https://github.com/provon/agent/issues?q=is%3Aissue+label%3Aprovon-repair',
    });
  });

  it('uses the configured GitLab instance and falls back to gitlab.com', () => {
    expect(
      issueTrackerTarget(
        connector('gitlab', {
          instanceUrl: 'https://git.example.com/',
          accountName: '',
          defaultNamespace: 'team',
          defaultProject: 'bot',
        }),
      ),
    ).toEqual({
      destination: 'team/bot',
      issuesUrl: 'https://git.example.com/team/bot/-/issues?label_name%5B%5D=provon-repair',
    });
    expect(
      issueTrackerTarget(
        connector('gitlab', {
          instanceUrl: '',
          accountName: '',
          defaultNamespace: 'team',
          defaultProject: 'bot',
        }),
      ).issuesUrl,
    ).toBe('https://gitlab.com/team/bot/-/issues?label_name%5B%5D=provon-repair');
  });

  it('builds a Jira JQL link only when the site URL is known', () => {
    const withSite = issueTrackerTarget(
      connector('jira', {
        siteUrl: 'https://acme.atlassian.net',
        defaultProjectKey: 'ENG',
        defaultIssueType: 'Bug',
      }),
    );
    expect(withSite.destination).toBe('ENG · Bug');
    expect(new URL(withSite.issuesUrl!).searchParams.get('jql')).toBe(
      'project = "ENG" AND labels = provon-repair',
    );
    expect(
      issueTrackerTarget(
        connector('jira', { siteUrl: '', defaultProjectKey: 'ENG', defaultIssueType: 'Bug' }),
      ),
    ).toEqual({ destination: 'ENG · Bug', issuesUrl: null });
  });

  it('describes the Linear team but offers no issue link', () => {
    expect(
      issueTrackerTarget(
        connector('linear', { workspaceName: 'Acme', defaultTeamId: 'ENG', defaultProjectId: '' }),
      ),
    ).toEqual({ destination: 'Acme · ENG', issuesUrl: null });
  });

  it('reports a missing default destination', () => {
    expect(
      issueTrackerTarget(
        connector('github', { accountName: '', defaultOwner: 'provon', defaultRepo: '' }),
      ),
    ).toEqual({ destination: null, issuesUrl: null });
  });

  it('rejects non-http base URLs', () => {
    expect(
      issueTrackerTarget(
        connector('jira', {
          siteUrl: 'javascript:alert(1)',
          defaultProjectKey: 'ENG',
          defaultIssueType: 'Bug',
        }),
      ).issuesUrl,
    ).toBeNull();
  });
});
