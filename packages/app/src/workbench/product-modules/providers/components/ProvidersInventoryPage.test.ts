import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(__dirname, 'ProvidersInventoryPage.svelte'), 'utf8');
const ast = parse(source, { modern: true });

type Node = { type: string; name?: string; expression?: { name?: string }; [key: string]: unknown };

function nodesOfType(value: unknown, type: string): Node[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap((item) => nodesOfType(item, type));
  const node = value as Node;
  return [
    ...(node.type === type ? [node] : []),
    ...Object.values(node).flatMap((child) => nodesOfType(child, type)),
  ];
}

function components(value: unknown, name: string): Node[] {
  return nodesOfType(value, 'Component').filter((node) => node.name === name);
}

describe('providers page toolbar popovers', () => {
  it('mounts only one RoutingControl for the shared open state', () => {
    // CSS-hidden duplicates still portal their content and register an outside-click layer.
    // Sharing open across wide/narrow instances made either instance dismiss the other.
    expect(components(ast, 'RoutingControl')).toHaveLength(1);
  });

  it('keeps routing in the single toolbar cluster and has moved trace capture out', () => {
    const cluster = nodesOfType(ast, 'SnippetBlock').find(
      (node) => node.expression?.name === 'actionsStart',
    );
    expect(cluster).toBeDefined();
    expect(components(cluster, 'RoutingControl')).toHaveLength(1);
    // Trace capture now lives in Guardrails; Models only owns provider/routing controls.
    expect(components(cluster, 'TraceCaptureControl')).toHaveLength(0);
    expect(components(ast, 'TraceCaptureControl')).toHaveLength(0);
  });

  it('retains one open binding for the toolbar and the panel deep link', () => {
    const control = components(ast, 'RoutingControl')[0];
    const markup = source.slice(control.start as number, control.end as number);
    expect(markup).toContain('bind:open={routingPopoverOpen}');
    expect(source).toContain("page.url.searchParams.get('panel') === 'routing'");
  });

  it('shares one persistent toolbar across chat and decision inventories', () => {
    expect(components(ast, 'ProvidersViewSwitch')).toHaveLength(1);
    expect(source).toContain('<ProvidersViewSwitch');
    expect(source).toContain('{chatModelCount}');
    expect(source).toContain('{decisionModelCount}');
    // The live/total StatusCount was removed in favor of model counts on the switch.
    expect(source).not.toContain('<StatusCount');
    // Routing is one organization-wide policy tree: the single instance must receive
    // every key (not the active family slice) and must not be family-gated.
    const routing = components(ast, 'RoutingControl')[0];
    const routingMarkup = source.slice(routing.start as number, routing.end as number);
    expect(routingMarkup).toContain('keys: data.providerKeys.keys');
    expect(routingMarkup).not.toContain('familyManagedKeys');
    // No family branching may remain inside the shared toolbar chrome, so both
    // tabs render Routing and the overflow action identically.
    const toolbar = source.slice(source.indexOf('<PageToolbar'), source.indexOf('</PageToolbar>'));
    expect(toolbar).not.toContain("family === 'chat'");
    expect(toolbar).toContain('<RoutingControl');
    expect(toolbar).not.toContain('TraceCaptureControl');
    expect(toolbar).toContain('<DropdownMenu.Root>');
    // No search/filter group precedes the secondary actions, so the shared
    // toolbar hairline between Routing and the overflow menu stays hidden.
    expect(toolbar).toContain('showActionsSeparator={false}');
  });

  it('uses organization-scoped gateway clients and settings links', () => {
    expect(source).toContain('apiClient.withOrganization(data.organization.id)');
    expect(source).toContain('workspaceOrganizationRoutes.modelsDecision(data.organizationSlug)');
    expect(source).toContain('workspaceOrganizationRoutes.models(data.organizationSlug)');
    expect(source).not.toContain('withProject');
    expect(source).not.toContain('/v1/projects/');
  });

  it('keeps the remove-all confirmation available for every family', () => {
    expect(source).toContain(
      'const canRemoveGatewaySettings = $derived(Boolean(data.gatewaySettings));',
    );
    const dialog = source.slice(
      source.indexOf('<!-- Remove all settings confirmation'),
      source.indexOf('</AlertDialog.Root>'),
    );
    expect(dialog).not.toContain("{#if family === 'chat'}");
    expect(dialog).toContain('{allConfiguredProviderCount}');
  });

  it('keeps no gateway pause switch in the right cluster', () => {
    const snippets = nodesOfType(ast, 'SnippetBlock');
    const leading = snippets.find((node) => node.expression?.name === 'leading');
    const actionsStart = snippets.find((node) => node.expression?.name === 'actionsStart');
    expect(leading).toBeDefined();
    expect(actionsStart).toBeDefined();
    expect(components(leading, 'Segmented')).toHaveLength(0);
    expect(components(actionsStart, 'Segmented')).toHaveLength(0);
    expect(components(actionsStart, 'Switch')).toHaveLength(0);
    expect(components(ast, 'Switch')).toHaveLength(0);
  });

  it('keeps the settings menu and disables its only item until a record exists', () => {
    // The menu must not open as a blank popover, and the toolbar action must not
    // disappear either: the item stays visible but inert without stored settings.
    const items = components(ast, 'DropdownMenu.Item');
    expect(items).toHaveLength(2);
    for (const item of items) {
      const attributes = item.attributes as Array<{ name?: string }> | undefined;
      expect(attributes?.some((attribute) => attribute.name === 'disabled')).toBe(true);
    }
    expect(source).toContain('disabled={!canRemoveGatewaySettings}');
  });
});
