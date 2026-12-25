import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const pageComponentsDir = __dirname;
const productModulesDir = resolve(pageComponentsDir, '../../../workbench/product-modules');

const toolbarViews = {
  sessions: resolve(
    productModulesDir,
    'observability/components/conversations/SessionsPage.svelte',
  ),
  findings: resolve(productModulesDir, 'findings/routes/projects/[projectId]/findings/page.svelte'),
  dashboard: resolve(
    pageComponentsDir,
    '../../../workbench/product-modules/dashboard/components/DashboardToolbar.svelte',
  ),
  rules: resolve(productModulesDir, 'rules/RulesWorkspace.svelte'),
};

const toolbarSource = readFileSync(resolve(pageComponentsDir, 'PageToolbar.svelte'), 'utf8');
const toolbarChipSource = readFileSync(resolve(pageComponentsDir, 'ToolbarChip.svelte'), 'utf8');
const appCssSource = readFileSync(
  resolve(pageComponentsDir, '../../../lib/styles/app.css'),
  'utf8',
);
const rulesGuardrailToolbarSource = readFileSync(
  resolve(productModulesDir, 'rules/guardrails/GuardrailToolbar.svelte'),
  'utf8',
);
const rulesWorkspaceSource = readFileSync(
  resolve(productModulesDir, 'rules/RulesWorkspace.svelte'),
  'utf8',
);
const findingsPageSource = readFileSync(
  resolve(productModulesDir, 'findings/routes/projects/[projectId]/findings/page.svelte'),
  'utf8',
);

// Views whose leading cluster carries preset-view tabs directly in the
// page; those tabs must live inside a ToolbarScrollTrack so they scroll
// instead of wrapping.
const tabbedViews = {
  sessions: resolve(
    productModulesDir,
    'observability/components/conversations/SessionsPage.svelte',
  ),
  findings: resolve(productModulesDir, 'findings/routes/projects/[projectId]/findings/page.svelte'),
  dashboard: resolve(
    pageComponentsDir,
    '../../../workbench/product-modules/dashboard/components/DashboardToolbar.svelte',
  ),
  rules: resolve(productModulesDir, 'rules/RulesWorkspace.svelte'),
};

describe('PageToolbar reusable page toolbar', () => {
  it('centralizes the inline search, filter badge and narrow overflow controls', () => {
    expect(toolbarSource).toContain('aria-label={searchAriaLabel}');
    expect(toolbarSource).toContain('activeFilterCount');
    expect(toolbarSource).toContain('aria-label="More page actions"');
  });

  for (const [name, path] of Object.entries(tabbedViews)) {
    it(`${name} toolbar scrolls its preset-view tabs inside a ToolbarScrollTrack`, () => {
      const source = readFileSync(path, 'utf8');
      expect(source).toContain('ToolbarScrollTrack');
      const trackOpen = source.search(/<ToolbarScrollTrack[\s>]/);
      const trackSection = source.slice(trackOpen, source.indexOf('</ToolbarScrollTrack>'));
      expect(trackSection).toContain('<PresetViewTabs');
    });
  }

  // Views whose time-range selector is pinned at the front of the right
  // action cluster rather than leading the left cluster.
  const timeRangeViews = {
    sessions: resolve(
      productModulesDir,
      'observability/components/conversations/SessionsPage.svelte',
    ),
    findings: resolve(
      productModulesDir,
      'findings/routes/projects/[projectId]/findings/page.svelte',
    ),
    dashboard: resolve(
      pageComponentsDir,
      '../../../workbench/product-modules/dashboard/components/DashboardToolbar.svelte',
    ),
  };

  function snippetBody(source: string, name: string): string {
    const open = source.indexOf(`{#snippet ${name}()}`);
    expect(open, `missing snippet ${name}`).toBeGreaterThan(-1);
    return source.slice(open, source.indexOf('{/snippet}', open));
  }

  it('renders the actionsStart cluster before search', () => {
    expect(toolbarSource).toContain('actionsStart?: Snippet');
    const renderAt = toolbarSource.indexOf('{@render actionsStart()}');
    expect(renderAt).toBeGreaterThan(-1);
    expect(renderAt).toBeLessThan(toolbarSource.indexOf('{#if showSearch}'));
  });

  for (const [name, path] of Object.entries(timeRangeViews)) {
    it(`${name} pins its time-range selector at the front of the action cluster`, () => {
      const source = readFileSync(path, 'utf8');
      expect(snippetBody(source, 'actionsStart')).toContain('<TimeRangeSelect');
      expect(snippetBody(source, 'leading')).not.toContain('TimeRangeSelect');
    });
  }

  it('pins the new-dashboard action after the left-side dashboard tab track', () => {
    const dashboardSource = readFileSync(toolbarViews.dashboard, 'utf8');
    const leadingSection = dashboardSource.slice(
      dashboardSource.indexOf('{#snippet leading()}'),
      dashboardSource.indexOf('{#snippet filterTrigger()}'),
    );
    const filterTriggerSection = dashboardSource.slice(
      dashboardSource.indexOf('{#snippet filterTrigger()}'),
      dashboardSource.indexOf('{#snippet actions()}'),
    );

    expect(leadingSection).toContain('aria-label="New dashboard"');
    expect(leadingSection.indexOf('aria-label="New dashboard"')).toBeGreaterThan(
      leadingSection.indexOf('</ToolbarScrollTrack>'),
    );
    expect(filterTriggerSection).not.toContain('aria-label="New dashboard"');
  });

  for (const [name, path] of Object.entries(toolbarViews)) {
    describe(`${name} toolbar view`, () => {
      const source = readFileSync(path, 'utf8');

      it('consumes the reusable PageToolbar', () => {
        expect(source).toContain('PageToolbar');
      });

      it('does not bring back the legacy ActionBar', () => {
        expect(source).not.toContain('<ActionBar');
      });
    });
  }

  describe('icon+text toolbar chip contract', () => {
    it('defines the container query contract in the global stylesheet', () => {
      expect(appCssSource).toContain('.toolbar-bar');
      expect(appCssSource).toContain('container-type: inline-size');
      expect(appCssSource).toContain('@container');
      expect(appCssSource).toContain("data-priority='low'");
      expect(appCssSource).toContain("data-priority='normal'");
      expect(appCssSource).toContain("data-priority='high'");
    });

    it('renders the shared ToolbarChip atom with label and priority', () => {
      expect(toolbarChipSource).toContain('toolbar-chip-label');
      expect(toolbarChipSource).toContain('data-priority={priority}');
      expect(toolbarChipSource).toContain('label: string');
    });

    it('upgrades the built-in PageToolbar actions to labeled chips', () => {
      expect(toolbarSource).toContain('toolbar-bar');
      expect(toolbarSource).toContain('<ToolbarChip');
      expect(toolbarSource).toContain('label="Search"');
      expect(toolbarSource).toContain('label={filtersToggleLabel}');
      expect(toolbarSource).toContain('label="Columns"');
      expect(toolbarSource).toContain('label="Rows"');
      expect(toolbarSource).toContain('label={refreshText}');
    });

    it('migrates the Rules guardrails surface off the local gh-chip pattern onto ToolbarChip', () => {
      expect(rulesGuardrailToolbarSource).toContain('<ToolbarChip');
      expect(rulesGuardrailToolbarSource).not.toContain('gh-chip');
      expect(rulesGuardrailToolbarSource).not.toContain('guardrail-header-bar');
      // The unified Rules workspace composes the shared PageToolbar; the
      // toolbar-bar container-query context lives on PageToolbar itself.
      expect(rulesWorkspaceSource).toContain('<PageToolbar');
      expect(toolbarSource).toContain('toolbar-bar');
    });

    it('links Findings rule configuration to the unified Rules diagnostics filter', () => {
      expect(findingsPageSource).toContain(
        "workspaceProjectRoutes.rules(data.projectId, { family: 'diagnostics' })",
      );
      expect(findingsPageSource).toContain('Configure rules');
      expect(findingsPageSource).not.toContain('DiagnosticRulesDrawer');
      const trackersSource = readFileSync(
        resolve(productModulesDir, 'findings/components/IssueTrackerPopover.svelte'),
        'utf8',
      );
      expect(trackersSource).toContain('label="Trackers"');
    });
  });
});
