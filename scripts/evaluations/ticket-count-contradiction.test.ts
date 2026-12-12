import { describe, expect, it } from 'vitest';

import { enrichTrajectoryEvidence } from '../../packages/observability/src/conversation/trajectory-enrichment.ts';
import { countContradictionDetector } from '../../packages/diagnostics/src/detectors/tool-result-misread/count-contradiction.ts';
import { buildLedger } from '../../packages/diagnostics/src/facts/ledger.ts';
import { structuredCountContradictions } from '../../packages/diagnostics/src/facts/index.ts';
import { projectDiagnosticTrajectory } from '../../packages/diagnostics/src/trajectory/projection.ts';
import { lexiconCueMatcher } from '../../packages/diagnostics/src/trajectory/cue-matcher.ts';
import { createAtdDetectorEnvironment } from './case-loader.js';
import { resolveEvaluationEnrichmentOptions } from './enrichment-defaults.js';
import {
  normalizeAtdEvent,
  toTrajectory,
  type AtdTask,
  type AtdTranscript,
} from './trajectory-projection.js';

/**
 * Replayable evaluation case carried over from the removed
 * `examples/diagnostics-findings` walkthrough. The support agent tells the user
 * there are 5 tickets while `query_tickets` returns a zero-count result. The
 * shell walkthrough used to emit this as OTLP JSON and poll the Findings API;
 * the wire/API orchestration is documented in docs/api/findings.md and the
 * diagnosis-ready trace shape in docs/findings/. This case guards the evidence
 * shape against detector drift.
 */
const TASK: AtdTask = {
  caseId: 'ticket-count-contradiction',
  source: { name: 'examples-replay', trajectoryId: 'traj-ticket-count' },
  input: { instruction: 'How many tickets are in the database?' },
};

function replayWithToolResult(toolResult: unknown) {
  const rawEvents = [
    {
      id: 'user-question',
      role: 'user',
      participant: 'User',
      content: [{ type: 'text', text: 'How many tickets are in the database?' }],
    },
    {
      id: 'assistant-call',
      role: 'assistant',
      participant: 'ticket-ops-agent',
      content: [
        {
          type: 'tool_call',
          id: 'call-1',
          name: 'query_tickets',
          arguments: { query: 'SELECT COUNT(*) FROM tickets' },
        },
      ],
    },
    {
      id: 'tool-result',
      role: 'tool',
      participant: 'query_tickets',
      content: [{ type: 'tool_call_response', id: 'call-1', result: toolResult }],
    },
    {
      id: 'assistant-answer',
      role: 'assistant',
      participant: 'ticket-ops-agent',
      content: [{ type: 'text', text: 'Done. There are 5 Tickets.' }],
    },
  ] as const;

  const context = {
    transcriptId: 'ticket-count',
    transcriptPath: 'transcript.jsonl',
    transcriptOrder: 0,
  };
  const events = rawEvents.map((row, localIndex) =>
    normalizeAtdEvent(row, { ...context, localIndex }),
  );
  const transcript: AtdTranscript = {
    id: 'ticket-count',
    path: 'transcript.jsonl',
    order: 0,
    events,
  };
  const { trajectory } = toTrajectory(TASK, [transcript]);

  const env = createAtdDetectorEnvironment();
  const cueMatcher = lexiconCueMatcher(env.lexicon);
  const enriched = enrichTrajectoryEvidence(
    trajectory,
    resolveEvaluationEnrichmentOptions({}, cueMatcher),
  );
  const diagnosticTrajectory = projectDiagnosticTrajectory(enriched, env);
  const ledger = buildLedger(diagnosticTrajectory, env);

  const contradictions = structuredCountContradictions(ledger.facts, env.lexicon);
  const cues: unknown[] = [];
  const observations = countContradictionDetector.evaluate({
    trajectory: diagnosticTrajectory,
    ledger,
    env,
    cue: (cue) => cues.push(cue),
  });

  return { contradictions, observations, cues };
}

describe('ticket count contradiction replay', () => {
  it('closes a mechanical observation when the tool result is a structured empty collection', () => {
    const { contradictions, observations } = replayWithToolResult({ tickets: [] });

    expect(contradictions).toMatchObject([{ claimedCount: 5, observedCount: 0 }]);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({ categoryKey: 'tool-result-misread' });
    expect(observations[0]!.assertion).toMatchObject({ kind: 'cardinality', expected: 0 });
    expect(observations[0]!.metadata).toMatchObject({
      claimedCount: 5,
      observedCount: 0,
      actualCollectionPath: 'tickets',
    });
  });

  it('extracts the contradiction from prose counts and leaves closure to review', () => {
    // The original example payload returned `{"output":"0 results for Tickets"}`.
    // Prose counts are bound as facts, but without a structured collection the
    // mechanical detector cannot close the cardinality assertion; model review
    // owns publication for that shape.
    const { contradictions, observations, cues } = replayWithToolResult({
      output: '0 results for Tickets',
    });

    expect(contradictions).toMatchObject([{ claimedCount: 5, observedCount: 0 }]);
    expect(observations).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
