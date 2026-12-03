import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The conversation ID column must open the trace drawer in Trajectory view
 * rather than navigating away to the full trace page.
 */

function consoleSource(): string {
  return readFileSync(resolve(__dirname, 'TraceConsole.svelte'), 'utf8');
}

function drawerSource(): string {
  return readFileSync(resolve(__dirname, 'TraceDetailDrawer.svelte'), 'utf8');
}

describe('conversation ID cell opens the trace drawer in Trajectory view', () => {
  it('clicking the cell opens the drawer instead of navigating', () => {
    const src = consoleSource();
    expect(src).toContain('void openConversationTrajectory(row.trace)');
    // The old behaviour navigated to the trace page; the drawer must be used now.
    expect(src).not.toContain('goToConversationLatestTrace');
    expect(src).not.toContain('import { goto }');
    expect(src).not.toContain('view=trajectory');
  });

  it('the cell requests trajectory and reuses the row trace as the anchor', () => {
    const src = consoleSource();
    const start = src.indexOf('async function openConversationTrajectory');
    expect(start).toBeGreaterThan(-1);
    const fn = src.slice(start, src.indexOf('\n  }', start));
    expect(fn).toContain("requestedDrawerView = 'trajectory'");
    // The drawer owns its detail session; the console only selects the anchor trace.
    expect(fn).toContain('selectedTrace = trace');
  });

  it('a plain row click clears the request so the stored preference still wins', () => {
    const src = consoleSource();
    const start = src.indexOf('function openTrace(');
    const fn = src.slice(start, src.indexOf('\n  }', start));
    expect(fn).toContain('requestedDrawerView = null');
  });

  it('the console passes the requested view to the drawer', () => {
    const src = consoleSource();
    expect(src).toContain('requestedView={requestedDrawerView}');
  });

  it('the drawer accepts requestedView and resolves it through the shared helper', () => {
    const src = drawerSource();
    expect(src).toContain('requestedView = null,');
    expect(src).toContain('requestedView?: TraceDetailViewMode | null');
    expect(src).toContain('resolveTraceDetailViewMode({');
    expect(src).toContain('requested: requestedView');
  });

  it('the drawer does not persist a one-off request as the preference', () => {
    const src = drawerSource();
    // storeTraceDetailViewMode may only be called from an explicit toggle and
    // the 409 fallback — never from the requestedView resolution effect.
    const effectStart = src.indexOf('$effect(() => {');
    const effectEnd = src.indexOf('function handleViewChange', effectStart);
    expect(src.slice(effectStart, effectEnd)).not.toContain('storeTraceDetailViewMode');

    const toggleStart = src.indexOf('function handleViewChange');
    const toggleEnd = src.indexOf('\n  }', toggleStart);
    expect(src.slice(toggleStart, toggleEnd)).toContain('storeTraceDetailViewMode(next)');
  });
});
