import { describe, expect, it } from 'vitest';
import type { OTelSpan } from '@provon/telemetry-schema';
import type { Session, SessionEvent } from './dsh-types.js';
import { TraceManager } from './trace-manager.js';

function event(type: string, seq: number, data: unknown): SessionEvent {
  return { type, seq, time: 1000 + seq, data };
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('TraceManager', () => {
  it('keeps a subagent in the parent conversation with its catalog identity', async () => {
    const spans: OTelSpan[] = [];
    const manager = new TraceManager({
      content: 'full',
      resourceAttributes: () => ({ 'service.name': 'deepseek-harness' }),
      sink: (batch) => spans.push(...batch),
      onTrace: () => undefined,
    });

    const parent: Session = { id: 'parent', header: { cwd: '/workspace' } };
    manager.handle(
      parent,
      event('subagent/catalog', 0, {
        childId: 'child',
        name: 'reviewer',
        label: 'Independent review',
      }),
    );
    manager.handle(parent, event('turn/start', 1, { turn: 1 }));
    manager.handle(parent, event('turn/end', 2, { turn: 1, reason: { kind: 'completed' } }));

    const child: Session = {
      id: 'child',
      header: {
        cwd: '/workspace',
        parentSession: 'parent',
        origin: 'subagent',
        delegationDepth: 1,
      },
    };
    manager.handle(child, event('turn/start', 0, { turn: 1 }));
    manager.handle(child, event('turn/end', 1, { turn: 1, reason: { kind: 'completed' } }));
    await settle();

    const roots = spans.filter((span) => span.name === 'deepseek-harness turn');
    expect(roots).toHaveLength(2);
    const parentRoot = roots.find(
      (span) => span.attributes['gen_ai.agent.id'] === 'deepseek-harness',
    );
    const childRoot = roots.find((span) => span.attributes['gen_ai.agent.id'] === 'reviewer');
    expect(parentRoot?.attributes['provon.conversation.completion_contract']).toBe('either');
    expect(childRoot?.attributes['provon.conversation.completion_contract']).toBeUndefined();
    expect(childRoot?.attributes['gen_ai.agent.name']).toBe('Independent review');
    expect(childRoot?.conversation_id).toBe('parent');
  });

  it('captures cwd on the trace-disabled observe path and from pre-step hints', () => {
    const manager = new TraceManager({
      content: 'full',
      resourceAttributes: () => ({}),
      sink: () => undefined,
      onTrace: () => undefined,
    });

    // traceEnabled=false routes events through observe(); cwd must still be known.
    manager.observe(
      { id: 's1', header: { cwd: '/ws-from-header' } },
      event('session/start', 1, {}),
    );
    expect(manager.cwdFor('s1')).toBe('/ws-from-header');

    manager.observe({ id: 's2' }, event('working-directory/change', 2, { cwd: '/ws-changed' }));
    expect(manager.cwdFor('s2')).toBe('/ws-changed');

    manager.rememberCwd('s3', '/ws-prestep');
    expect(manager.cwdFor('s3')).toBe('/ws-prestep');
  });
});
