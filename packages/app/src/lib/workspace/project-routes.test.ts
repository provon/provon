import { describe, expect, it } from 'vitest';
import { defaultProjectRoute, workspaceProjectRoutes } from './project-routes';

describe('workspace project routes', () => {
  it('uses Dashboard as the project entry route', () => {
    expect(defaultProjectRoute({ slug: 'project-slug' })).toBe('/projects/project-slug/dashboard');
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
    expect(workspaceProjectRoutes.rules('project_1', { family: 'diagnostics' })).toBe(
      '/projects/project_1/rules?family=diagnostics',
    );
    expect(workspaceProjectRoutes.rules('project_1', { family: 'guardrails' })).toBe(
      '/projects/project_1/rules?family=guardrails',
    );
    expect(
      workspaceProjectRoutes.rules('project_1', {
        search: 'q=grounding',
        family: 'diagnostics',
      }),
    ).toBe('/projects/project_1/rules?q=grounding&family=diagnostics');
  });
});
