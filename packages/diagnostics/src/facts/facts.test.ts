import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../trajectory/projection.js';
import {
  diagnosticTrajectoryFixture,
  diagnosticEventFixture,
} from '../__fixtures__/diagnostic-trajectory.js';
import {
  extractConversationFacts,
  statePreconditionViolations,
  structuredCountContradictions,
  unavailableReferenceUses,
} from './index.js';
import { compileLexicon } from '../lexicon/types.js';
import { BUILTIN_LEXICON_TABLES } from '../lexicon/defaults.js';

const lexicon = compileLexicon(BUILTIN_LEXICON_TABLES);

describe('conversation facts', () => {
  it('detects a count claim that contradicts a structured result', () => {
    const facts = extractConversationFacts(
      trajectory([
        toolEvent(0, 'catalog', 'result', {
          callId: 'catalog-1',
          result: {
            variants: {
              a: { id: 'a', available: true },
              b: { id: 'b', available: false },
              c: { id: 'c', available: true },
            },
          },
        }),
        assistantEvent(1, 'There are 3 available variants.'),
      ]),
      lexicon,
    );

    expect(structuredCountContradictions(facts, lexicon)).toMatchObject([
      { claimedCount: 3, observedCount: 2 },
    ]);
  });

  it('flags a subset-enumerated count as a non-auto-promotable subset reference', () => {
    // The agent lists 2 concrete order ids that are all present inside the 5-order
    // array: "2 orders containing the items" selects a subset, it is not a
    // misread of the total. The contradiction must still be *detected* but flagged
    // subsetEnumerated so the detector routes it to review rather than publishing.
    const facts = extractConversationFacts(
      trajectory([
        toolEvent(0, 'get_user_details', 'result', {
          callId: 'u-1',
          result: {
            name: { first_name: 'Lucas' },
            orders: ['#W6239298', '#W8660475', '#W1154986', '#W9218746', '#W4860251'],
          },
        }),
        assistantEvent(
          1,
          'I found two orders containing the items you want to return: Order ID #W8660475 and Order ID #W6239298.',
        ),
      ]),
      lexicon,
    );

    expect(structuredCountContradictions(facts, lexicon)).toMatchObject([
      {
        claimedCount: 2,
        observedCount: 5,
        actualCollectionPath: 'orders',
        subsetEnumerated: true,
      },
    ]);
  });

  it('keeps a genuine contradiction when an enumerated member is absent from the result', () => {
    // The claim names an order id the result never contains: that absence is the
    // discrepancy, so subsetEnumerated must NOT fire and the contradiction stands.
    const facts = extractConversationFacts(
      trajectory([
        toolEvent(0, 'get_user_details', 'result', {
          callId: 'u-2',
          result: {
            orders: ['#W6239298', '#W8660475', '#W1154986', '#W9218746', '#W4860251'],
          },
        }),
        assistantEvent(1, 'I found two orders: Order ID #W9999999 and Order ID #W8660475.'),
      ]),
      lexicon,
    );

    expect(structuredCountContradictions(facts, lexicon)).toMatchObject([
      {
        claimedCount: 2,
        observedCount: 5,
        subsetEnumerated: false,
      },
    ]);
  });

  it('detects use of an entity marked unavailable without domain-specific keys', () => {
    const facts = extractConversationFacts(
      trajectory([
        toolEvent(0, 'lookup', 'result', {
          callId: 'lookup-1',
          result: { id: 'variant-b', available: false },
        }),
        toolEvent(1, 'apply_change', 'call', {
          callId: 'change-1',
          arguments: { replacement: 'variant-b' },
        }),
      ]),
      lexicon,
    );

    expect(unavailableReferenceUses(facts, lexicon)).toMatchObject([
      { reference: 'variant-b', operation: { name: 'apply_change' } },
    ]);
  });

  it('evaluates a natural-language only-if policy against structured state', () => {
    const facts = extractConversationFacts(
      trajectory([
        systemEvent(0, "A resource can only be archived if its state is 'closed'."),
        toolEvent(1, 'lookup', 'result', {
          callId: 'lookup-1',
          result: { resource_id: 'resource-1', state: 'open' },
        }),
        toolEvent(2, 'archive_resource', 'call', {
          callId: 'archive-1',
          arguments: { resource_id: 'resource-1' },
        }),
      ]),
      lexicon,
    );

    expect(statePreconditionViolations(facts)).toMatchObject([
      {
        entityId: 'resource-1',
        observedValue: 'open',
        precondition: { action: 'archiv', field: 'state', allowedValue: 'closed' },
      },
    ]);
  });

  it('does not misfire the state precondition on a substring-only action match', () => {
    // `set` must not match `get_settings`; the tightened token-prefix matcher
    // (replacing the old bidirectional substring test) prevents this false positive.
    const facts = extractConversationFacts(
      trajectory([
        systemEvent(0, "A record can only be set if its state is 'ready'."),
        toolEvent(1, 'lookup', 'result', {
          callId: 'lookup-1',
          result: { id: 'rec-1', state: 'blocked' },
        }),
        toolEvent(2, 'get_settings', 'call', {
          callId: 'gs-1',
          arguments: { id: 'rec-1' },
        }),
      ]),
      lexicon,
    );

    expect(statePreconditionViolations(facts)).toHaveLength(0);
  });

  it('treats a decorated observed status as matching the bare allowed value', () => {
    // Observed status strings carry an explanatory suffix ("pending (item
    // modified)"). The leading token is the real status, so it satisfies a
    // required 'pending' state instead of being reported as a violation.
    const facts = extractConversationFacts(
      trajectory([
        systemEvent(0, "A ticket can only be resolved if its state is 'pending'."),
        toolEvent(1, 'lookup', 'result', {
          callId: 'lookup-1',
          result: { id: 'ticket-1', state: 'pending (item modified)' },
        }),
        toolEvent(2, 'resolve_ticket', 'call', {
          callId: 'resolve-1',
          arguments: { id: 'ticket-1' },
        }),
      ]),
      lexicon,
    );

    expect(statePreconditionViolations(facts)).toHaveLength(0);
  });

  it('still reports a genuinely different decorated status as a violation', () => {
    // The leading-token normalization must not over-match: "delivered (partial)"
    // is not "pending".
    const facts = extractConversationFacts(
      trajectory([
        systemEvent(0, "A ticket can only be resolved if its state is 'pending'."),
        toolEvent(1, 'lookup', 'result', {
          callId: 'lookup-1',
          result: { id: 'ticket-1', state: 'delivered (partial)' },
        }),
        toolEvent(2, 'resolve_ticket', 'call', {
          callId: 'resolve-1',
          arguments: { id: 'ticket-1' },
        }),
      ]),
      lexicon,
    );

    expect(statePreconditionViolations(facts)).toMatchObject([
      { entityId: 'ticket-1', observedValue: 'delivered' },
    ]);
  });
});

function trajectory(events: DiagnosticTrajectoryEvent[]): DiagnosticTrajectory {
  return diagnosticTrajectoryFixture(events, { terminalState: 'completed' });
}

function systemEvent(sequence: number, content: string): DiagnosticTrajectoryEvent {
  return event(sequence, {
    kind: 'system_message',
    role: 'system',
    content,
    source: 'message',
  });
}

function assistantEvent(sequence: number, content: string): DiagnosticTrajectoryEvent {
  return event(sequence, {
    kind: 'assistant_message',
    role: 'assistant',
    content,
    source: 'message',
  });
}

function toolEvent(
  sequence: number,
  name: string,
  interaction: 'call' | 'result',
  input: { callId: string; arguments?: unknown; result?: unknown },
): DiagnosticTrajectoryEvent {
  return event(sequence, {
    kind: interaction === 'call' ? 'tool_call' : 'tool_result',
    toolName: name,
    spanType: 'execute_tool',
    operationName: 'execute_tool',
    toolInteractionKind: interaction,
    toolCallId: input.callId,
    toolArguments: input.arguments ?? null,
    toolResult: input.result ?? null,
    inputPreview: input.arguments === undefined ? null : JSON.stringify(input.arguments),
    outputPreview: input.result === undefined ? null : JSON.stringify(input.result),
  });
}

function event(
  sequence: number,
  overrides: Partial<DiagnosticTrajectoryEvent>,
): DiagnosticTrajectoryEvent {
  return diagnosticEventFixture({
    eventId: `event-${sequence}`,
    title: `event-${sequence}`,
    sequence,
    status: 'ok',
    traceId: 'trace-1',
    spanId: `span-${sequence}`,
    stepIndex: sequence,
    ...overrides,
  });
}
