import { render } from 'svelte/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  closeTraceExplorer,
  openTraceExplorerList,
  pushTraceExplorerView,
  traceExplorer,
} from '$lib/observability/trace-explorer.svelte';

type SsrRenderer = { push: (html: string) => void };
type DrawerProps = {
  onClose: () => void;
  resizeHandleLabel: string;
  hideCloseButton: boolean;
  children?: (renderer: SsrRenderer) => void;
};

const { drawerMock, listMock, detailMock, userMock } = vi.hoisted(() => ({
  drawerMock: vi.fn(),
  listMock: vi.fn(),
  detailMock: vi.fn(),
  userMock: vi.fn(),
}));

vi.mock('$lib/api/browser-client', () => ({
  apiClient: { withProject: () => ({}) },
}));
vi.mock('$lib/api/gateway', () => ({
  getGatewayProviderCatalog: vi.fn(async () => ({})),
}));
vi.mock('$lib/gateway/provider-catalog', () => ({
  EMPTY_GATEWAY_PROVIDER_CATALOG: {},
}));
vi.mock('$lib/components/shell/ResizableDetailDrawer.svelte', () => ({
  default: (renderer: SsrRenderer, props: DrawerProps) => {
    drawerMock(props);
    renderer.push('<div data-testid="drawer">');
    props.children?.(renderer);
    renderer.push('</div>');
  },
}));
vi.mock('./TraceExplorerList.svelte', () => ({
  default: (renderer: SsrRenderer, props: unknown) => {
    listMock(props);
    renderer.push('<section data-layer="list">sessions list</section>');
  },
}));
vi.mock('./traces/TraceDetailPane.svelte', () => ({
  default: (renderer: SsrRenderer, props: unknown) => {
    detailMock(props);
    renderer.push('<section data-layer="detail">session detail</section>');
  },
}));
vi.mock('./users/UserDetailPane.svelte', () => ({
  default: (renderer: SsrRenderer, props: unknown) => {
    userMock(props);
    renderer.push('<section data-layer="user">user detail</section>');
  },
}));

import TraceExplorerDrawer from './TraceExplorerDrawer.svelte';

function renderDrawer(): string {
  return render(TraceExplorerDrawer, { props: { projectId: 'project-1' } }).body;
}

afterEach(() => {
  closeTraceExplorer();
  drawerMock.mockClear();
  listMock.mockClear();
  detailMock.mockClear();
  userMock.mockClear();
});

describe('TraceExplorerDrawer layered drawers', () => {
  it('keeps the Sessions list mounted and opens the session detail drawer above it', () => {
    openTraceExplorerList('project-1', { query: 'timeout' });
    pushTraceExplorerView({
      kind: 'conversation',
      conversationId: 'conv-1',
      requestedView: 'trajectory',
    });

    const html = renderDrawer();

    expect(html).toContain('sessions list');
    expect(html).toContain('session detail');
    expect(html.indexOf('sessions list')).toBeLessThan(html.indexOf('session detail'));
    expect(drawerMock).toHaveBeenCalledTimes(2);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(detailMock).toHaveBeenCalledTimes(1);

    const drawers = drawerMock.mock.calls.map(([props]) => props as DrawerProps);
    expect(drawers.map((props) => props.resizeHandleLabel)).toEqual([
      'Resize sessions',
      'Resize session detail',
    ]);
    expect(drawers.every((props) => props.hideCloseButton)).toBe(true);
  });

  it('closes only the detail drawer and leaves the list layer open', () => {
    openTraceExplorerList('project-1');
    pushTraceExplorerView({
      kind: 'conversation',
      conversationId: 'conv-1',
      requestedView: 'trajectory',
    });
    renderDrawer();

    const detailDrawer = drawerMock.mock.calls[1]?.[0] as DrawerProps;
    detailDrawer.onClose();

    expect(traceExplorer.current?.stack.map((layer) => layer.kind)).toEqual(['list']);
  });

  it('stacks a user drawer above the list and closes back to the list', () => {
    openTraceExplorerList('project-1');
    pushTraceExplorerView({ kind: 'user', userId: 'user-1' });

    const html = renderDrawer();

    expect(html).toContain('sessions list');
    expect(html).toContain('user detail');
    expect(userMock).toHaveBeenCalledTimes(1);
    expect(drawerMock).toHaveBeenCalledTimes(2);
    const drawers = drawerMock.mock.calls.map(([props]) => props as DrawerProps);
    expect(drawers.map((props) => props.resizeHandleLabel)).toEqual([
      'Resize sessions',
      'Resize user detail',
    ]);

    const userDrawer = drawers[1]!;
    userDrawer.onClose();
    expect(traceExplorer.current?.stack.map((layer) => layer.kind)).toEqual(['list']);
  });

  it('closes the whole explorer when the root list drawer closes', () => {
    openTraceExplorerList('project-1');
    renderDrawer();

    const listDrawer = drawerMock.mock.calls[0]?.[0] as DrawerProps;
    listDrawer.onClose();

    expect(traceExplorer.current).toBeNull();
  });
});
