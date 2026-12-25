import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const COMPONENT_PATH = resolve(__dirname, 'TraceDetailPage.svelte');

function componentSource(): string {
  return readFileSync(COMPONENT_PATH, 'utf8');
}

function selectSpanSource(): string {
  const source = componentSource();
  const start = source.indexOf('function selectSpan(');
  const end = source.indexOf('\n  }', start);
  return source.slice(start, end + 4);
}

describe('TraceDetailPage trajectory selection routing', () => {
  it('updates the selected span URL without rerunning the page loader', () => {
    const source = selectSpanSource();

    expect(source).toContain('workspaceProjectRoutes.sessionSpan(');
    expect(source).toContain('session.conversationId ?? routeConversationId');
    expect(source).toContain('replaceState(');
    expect(componentSource()).toContain('afterNavigate(() =>');
    expect(source).toContain('if (!routerReady ||');
    expect(source).not.toContain('goto(');
    expect(source).not.toContain('if (effectiveTraceId !== traceId) return');
  });

  it('preserves the active view query during shallow URL synchronization', () => {
    expect(selectSpanSource()).toContain('search: page.url.searchParams');
  });

  it('reads navigation identities from the step model call', () => {
    const source = componentSource();

    expect(source).toContain(
      'selectSpan(previousStep.model_call.span_id, previousStep.model_call.trace_id)',
    );
    expect(source).toContain(
      'selectSpan(nextStep.model_call.span_id, nextStep.model_call.trace_id)',
    );
    expect(source).not.toMatch(/selectSpan\((previousStep|nextStep)\.span_id/);
  });

  it('loads the selected view through the same session without a blocking page subject', () => {
    const source = componentSource();
    expect(source).toContain('createTraceDetailSession');
    expect(source).toContain('session.openConversation(target, active)');
    expect(source).toContain('session.loadView(active)');
    expect(source).toContain('spanSummaries={session.spanSummaries}');
    // The old post-mount conversation re-source path must be gone.
    expect(source).not.toContain('createConversationSpanSession');
    expect(source).not.toContain('usesConversationTree');
  });
});
