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

  it('routes dispatched tasks under the project tasks collection', () => {
    expect(workspaceProjectRoutes.tasks('project_1')).toBe('/projects/project_1/tasks');
    expect(workspaceProjectRoutes.task('project_1', 'attk:1')).toBe(
      '/projects/project_1/tasks/attk%3A1',
    );
  });

  it('builds nested resource paths without identity query parameters', () => {
    expect(workspaceProjectRoutes.sessionSpan('project_1', 'conversation:1', 'span:1')).toBe(
      '/projects/project_1/sessions/conversation%3A1/spans/span%3A1',
    );
    expect(workspaceProjectRoutes.finding('project_1', 'finding:1')).toBe(
      '/projects/project_1/findings/finding%3A1',
    );
    expect(workspaceProjectRoutes.mcpDetail('project_1', 'duckduckgo')).toBe(
      '/projects/project_1/mcp/duckduckgo',
    );
  });

  it('encodes the Rules family filter with product-facing query values', () => {
    expect(workspaceProjectRoutes.rules('project_1', { family: 'checks' })).toBe(
      '/projects/project_1/rules?family=checks',
    );
    expect(workspaceProjectRoutes.rules('project_1', { family: 'guardrails' })).toBe(
      '/projects/project_1/rules?family=guardrails',
    );
    expect(
      workspaceProjectRoutes.rules('project_1', {
        search: 'q=grounding',
        family: 'checks',
      }),
    ).toBe('/projects/project_1/rules?q=grounding&family=checks');
  });
});
