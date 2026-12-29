import { describe, expect, it } from 'vitest';
import { defaultProjectRoute, workspaceProjectRoutes } from './project-routes';

describe('workspace project routes', () => {
  it('uses the project home route as the project entry', () => {
    expect(defaultProjectRoute({ slug: 'project-slug' })).toBe('/projects/project-slug');
  });

  it('builds the project home route without a trailing path segment', () => {
    expect(workspaceProjectRoutes.home('project_1')).toBe('/projects/project_1');
    expect(workspaceProjectRoutes.home('project_1', { search: 'finding=finding_1' })).toBe(
      '/projects/project_1?finding=finding_1',
    );
  });

  it('uses the project dashboard path for the default dashboard', () => {
    expect(workspaceProjectRoutes.dashboard('project_1')).toBe('/projects/project_1/dashboard');
  });

  it('uses an encoded resource segment for a specific dashboard', () => {
    expect(
      workspaceProjectRoutes.dashboardDetail('project_1', 'dash:legacy', {
        search: 'range=24h',
      }),
    ).toBe('/projects/project_1/dashboard/dash%3Alegacy?range=24h');
  });

  it('routes a dispatched task to its project task detail page', () => {
    expect(workspaceProjectRoutes.task('project_1', 'attk:1')).toBe(
      '/projects/project_1/tasks/attk%3A1',
    );
  });

  it('builds nested resource paths without identity query parameters', () => {
    expect(workspaceProjectRoutes.finding('project_1', 'finding:1')).toBe(
      '/projects/project_1/findings/finding%3A1',
    );
  });

  it('routes MCP inside Project Settings', () => {
    expect(workspaceProjectRoutes.mcp('project_1')).toBe('/settings/projects/project_1/mcp');
    expect(workspaceProjectRoutes.mcp('project_1', { search: 'attention=1' })).toBe(
      '/settings/projects/project_1/mcp?attention=1',
    );
  });

  it('routes API keys inside Project Settings', () => {
    expect(workspaceProjectRoutes.apiKeys('project_1')).toBe(
      '/settings/projects/project_1/api-keys',
    );
    expect(workspaceProjectRoutes.apiKeys('project_1', { search: 'view=guarded' })).toBe(
      '/settings/projects/project_1/api-keys?view=guarded',
    );
  });

  it('routes Memories inside Project Settings', () => {
    expect(workspaceProjectRoutes.memories('project_1')).toBe(
      '/settings/projects/project_1/memories',
    );
    expect(workspaceProjectRoutes.memories('project_1', { search: 'status=archived' })).toBe(
      '/settings/projects/project_1/memories?status=archived',
    );
  });

  it('routes Rules inside Project Settings with product-facing family query values', () => {
    expect(workspaceProjectRoutes.rules('project_1')).toBe('/settings/projects/project_1/rules');
    expect(workspaceProjectRoutes.rules('project_1', { family: 'checks' })).toBe(
      '/settings/projects/project_1/rules?family=checks',
    );
    expect(workspaceProjectRoutes.rules('project_1', { family: 'guardrails' })).toBe(
      '/settings/projects/project_1/rules?family=guardrails',
    );
    expect(
      workspaceProjectRoutes.rules('project_1', {
        search: 'q=grounding',
        family: 'checks',
      }),
    ).toBe('/settings/projects/project_1/rules?q=grounding&family=checks');
  });
});
