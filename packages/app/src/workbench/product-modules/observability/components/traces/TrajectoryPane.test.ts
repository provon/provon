import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const COMPONENT_PATH = resolve(__dirname, 'TrajectoryPane.svelte');

function componentSource(): string {
  return readFileSync(COMPONENT_PATH, 'utf8');
}

function messageSection(source: string): string {
  return source.slice(
    source.indexOf("{:else if row.kind === 'message'}"),
    source.indexOf("{:else if row.kind === 'tool-event'}"),
  );
}

function stepSection(source: string): string {
  return source.slice(
    source.indexOf("{#if row.kind === 'step-divider'}"),
    source.indexOf("{:else if row.kind === 'message'}"),
  );
}

describe('TrajectoryPane message rows', () => {
  it('renders full messages from resolved step content, falling back to bounded outlines', () => {
    const src = componentSource();
    // Expanded steps resolve deferred content; full rows come only from that
    // content tier, never from the outline carried by the subject.
    expect(src).toContain("messageRows(step, content.input_messages, 'input', toolCallsById)");
    expect(src).toContain("messageRows(step, content.output_messages, 'output', toolCallsById)");
    expect(src).toContain("outlineRows(step, step.input_messages, 'input')");
    expect(src).toContain("outlineRows(step, step.output_messages, 'output')");
    expect(src).not.toContain('input_message_delta');
  });

  it('renders Turn as the primary label before Step and only shows Step for multi-step turns', () => {
    const src = componentSource();
    const section = stepSection(src);
    expect(section).toContain('Turn {row.turnNumber}');
    expect(section).toContain('{#if row.turnStepCount > 1}');
    expect(section).toContain('Step {row.stepNumber}');
    expect(section.indexOf('Turn {row.turnNumber}')).toBeLessThan(
      section.indexOf('Step {row.stepNumber}'),
    );
    expect(src).toContain('turnStepCount: turn.steps.length');
    expect(src).not.toContain('Turn {row.turnNumber} · Step {row.stepNumber}');
    expect(src).not.toContain('Model call {row.callNumber}');
  });

  it('does not repeat the operation name in the compact Step divider', () => {
    expect(stepSection(componentSource())).not.toContain('{step.operation_name}');
  });

  it('places an accessible sibling copy control on every message card', () => {
    const section = messageSection(componentSource());

    expect(section).toContain('const copyKey = messageKey(row, rowIndex)');
    expect(section).toContain('onclick={() => copyMessage(copyKey, row.message)}');
    expect(section).toContain('aria-label={copiedMessageKey === copyKey');
    expect(section).toContain('<Copy');
    expect(section).toContain('<Check');
  });

  it('supports per-step collapse without hiding search matches', () => {
    const src = componentSource();
    expect(src).toContain('collapsedStepKeys?: ReadonlySet<string>');
    expect(src).toContain('onToggleStep?: ((traceId: string, spanId: string) => void) | null');
    expect(src).toContain('aria-expanded={!isStepCollapsed(row.traceId, row.spanId)}');
    expect(src).not.toContain('if (!query) return allRows');
    expect(src).toContain('if (!query)');
    expect(src).toContain('hideCollapsedStepChildren = isStepCollapsed(row.traceId, row.spanId)');
    expect(src).toContain('else if (!hideCollapsedStepChildren)');
  });

  it('highlights only the Turn divider for step selection, never every message card', () => {
    const src = componentSource();
    expect(stepSection(src)).toContain('data-trajectory-selected={isRowSelected(row)}');
    expect(messageSection(src)).not.toContain('trajectory-card-selected');
    expect(messageSection(src)).not.toContain('data-trajectory-selected');
  });

  it('renders tool result content with call identity', () => {
    const src = componentSource();
    const section = src.slice(
      src.indexOf('{#if row.isToolRole}'),
      src.indexOf('{:else}', src.indexOf('{#if row.isToolRole}')),
    );
    expect(section).toContain('row.toolCallContext?.name');
    expect(section).toContain('row.toolCallContext.args');
    expect(section).toContain('Arguments');
    expect(section).toContain('Result');
    expect(section).toContain('row.toolCallId');
    expect(section).toContain('row.toolResult ?? prettyJson(row.message)');
  });

  it('uses one full-row Step toggle that reports its expanded state', () => {
    const section = stepSection(componentSource());
    expect(section).toContain('onclick={() => toggleStep(row)}');
    expect(section).toContain('aria-expanded={!isStepCollapsed(row.traceId, row.spanId)}');
    expect((section.match(/<button/g) ?? []).length).toBe(1);
  });
});

describe('TrajectoryPane viewport-gated content hydration', () => {
  it('hydrates step content through a viewport-rooted IntersectionObserver with a prefetch margin', () => {
    const src = componentSource();
    expect(src).toContain('new IntersectionObserver(');
    expect(src).toContain('const root = viewportRef;');
    expect(src).toContain('CONTENT_PREFETCH_MARGIN_PX');
    expect(src).toContain('rootMargin: `${CONTENT_PREFETCH_MARGIN_PX}px 0px`');
    // Only an intersecting, expanded step requests content.
    expect(src).toContain('if (!entry.isIntersecting) continue;');
    expect(src).toContain('if (!params || params.collapsed) continue;');
    expect(src).toContain('onEnsureStepContent(params.ref)');
  });

  it('attaches the lazy action to each step divider', () => {
    const section = stepSection(componentSource());
    expect(section).toContain('use:lazyStepContent={{');
    expect(section).toContain('ref: row.step.content_ref');
    expect(section).toContain('collapsed: isStepCollapsed(row.traceId, row.spanId)');
  });

  it('never eagerly ensures content for every expanded row outside the observer', () => {
    const src = componentSource();
    // Regression guard for the old global $effect that fetched ALL expanded steps.
    expect(src).not.toContain('onEnsureStepContent(row.traceId, row.spanId)');
    // Collapsed dividers must not be observed at all.
    expect(src).toContain('if (next.collapsed) {');
  });
});
