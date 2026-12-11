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

  it('keeps rich controls in the single cluster visible at both toolbar widths', () => {
    const cluster = nodesOfType(ast, 'SnippetBlock').find(
      (node) => node.expression?.name === 'actionsStart',
    );
    expect(cluster).toBeDefined();
    expect(components(cluster, 'RoutingControl')).toHaveLength(1);
    expect(components(cluster, 'TraceCaptureControl')).toHaveLength(1);
    expect(components(ast, 'TraceCaptureControl')).toHaveLength(1);
  });

  it('retains one open binding for the toolbar and the panel deep link', () => {
    const control = components(ast, 'RoutingControl')[0];
    const markup = source.slice(control.start as number, control.end as number);
    expect(markup).toContain('bind:open={routingPopoverOpen}');
    expect(source).toContain("page.url.searchParams.get('panel') === 'routing'");
  });

  it('switches provider inventories without duplicating the toolbar controls', () => {
    expect(components(ast, 'ProvidersViewSwitch')).toHaveLength(1);
    expect(source).toContain('<ProvidersViewSwitch projectSlug={data.projectSlug} {family} />');
    expect(source).toContain("{#if family === 'chat'}\n          <RoutingControl");
  });

  it('keeps gateway state in the right cluster', () => {
    const snippets = nodesOfType(ast, 'SnippetBlock');
    const leading = snippets.find((node) => node.expression?.name === 'leading');
    const actionsStart = snippets.find((node) => node.expression?.name === 'actionsStart');
    expect(leading).toBeDefined();
    expect(actionsStart).toBeDefined();
    expect(components(leading, 'Segmented')).toHaveLength(0);
    expect(components(actionsStart, 'Segmented')).toHaveLength(0);
    expect(components(actionsStart, 'Switch')).toHaveLength(1);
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
