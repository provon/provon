import { describe, expect, it } from 'vitest';
import {
  organizationsForNewProject,
  projectDestinationPreview,
  projectPreviewTitle,
  slugifyProjectName,
} from './new-project-form';

describe('slugifyProjectName', () => {
  it('mirrors the server workspace slug rule', () => {
    expect(slugifyProjectName("Ada's project")).toBe('ada-project');
    expect(slugifyProjectName('Ada\u2019s workspace')).toBe('ada-workspace');
    expect(slugifyProjectName("O'Reilly AI")).toBe('oreilly-ai');
    expect(slugifyProjectName('Customer support agent')).toBe('customer-support-agent');
  });

  it('falls back to the server default when nothing slug-worthy remains', () => {
    expect(slugifyProjectName('')).toBe('workspace');
    expect(slugifyProjectName('  🎱🎱  ')).toBe('workspace');
  });
});

describe('new project preview', () => {
  it('names the organization destination before anything is typed', () => {
    expect(projectDestinationPreview('Acme', '')).toBe('Goes in Acme');
    expect(projectDestinationPreview('', '')).toBe('Goes in your organization');
  });

  it('previews the derived slug once a name is typed', () => {
    expect(projectDestinationPreview('Acme', 'My Project')).toBe('Creates Acme / my-project');
    expect(projectDestinationPreview(null, 'My Project')).toBe('Creates my-project');
  });

  it('falls back to the dialog title while the name is empty', () => {
    expect(projectPreviewTitle('   ')).toBe('New project');
    expect(projectPreviewTitle(' My Project ')).toBe('My Project');
  });
});

describe('organizationsForNewProject', () => {
  it('keeps only roles that may create projects', () => {
    const organizations = [
      { id: 'owner', role: 'OWNER' as const },
      { id: 'admin', role: 'ADMIN' as const },
      { id: 'member', role: 'MEMBER' as const },
      { id: 'viewer', role: 'VIEWER' as const },
      { id: 'unknown' },
    ];

    expect(
      organizationsForNewProject(organizations).map((organization) => organization.id),
    ).toEqual(['owner', 'admin', 'member']);
  });
});
