import { describe, expect, it } from 'vitest';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
} from '../../src/diagnosis/index.js';
import { createReviewCache } from '../../src/diagnosis/review-cache.js';
import { builtinDiagnosticCatalog } from '../../src/detectors/catalog.js';
import {
  agentResponse,
  assistantMessage,
  invokeAgent,
  userMessage,
} from '../../src/detectors/__fixtures__/delegation-input.js';
import { makeFixtureTrajectory } from '../../src/detectors/__fixtures__/trajectory.js';
import { detectorEnvironmentFixture } from '../../src/__fixtures__/detector-environment.js';
import type { ConversationTrajectoryEvent } from '@provon/observability/conversation/trajectory';
import type { ReviewOutput } from '../../src/review/review-response.js';
import type { SignalReviewer, SignalVerdict } from '../../src/review/schema.js';
import type { ReviewBundle } from '../../src/review/schema.js';
import {
  closedEvidence,
  SUPPORTED_CASE_ASSESSMENT,
} from '../../src/__fixtures__/evidence-assessment.js';

function inconclusiveVerdict(signalId: string): SignalVerdict {
  return {
    signalId,
    disposition: 'inconclusive',
    causalRole: 'independent',
    parentSignalId: null,
    findingStatement: '',
    supportingFactIds: [],
    contradictingFactIds: [],
    caseAssessment: SUPPORTED_CASE_ASSESSMENT,
    evidence: closedEvidence(),
  };
}

function delegatingInvoke(
  id: string,
  sequence: number,
  agentName: string,
  instruction: string,
): ConversationTrajectoryEvent {
  const base = invokeAgent(id, sequence, agentName);
  return {
    ...base,
    content: { role: null, text: instruction, blocks: [{ type: 'text', content: instruction }] },
  };
}

function buildTrajectory() {
  return makeFixtureTrajectory({
    conversationId: 'conv-budget',
    events: [
      userMessage('u1', 0, 'Research the X100 model.'),
      delegatingInvoke(
        'ia1',
        1,
        'researcher',
        'find the current price and availability of the X100 model',
      ),
      agentResponse('r1', 2, 'researcher', 'I reviewed the request and summarized the background.'),
      {
        ...assistantMessage(
          'ctx1',
          4,
          'is_request_satisfied: { "answer": false, "reason": "not yet found price" }',
        ),
        kind: 'span' as const,
        source: {
          kind: 'span' as const,
          traceId: 'trace-1',
          spanId: 'span-ctx1',
          parentSpanId: null,
        },
      },
    ],
  });
}

function countingReviewer(): {
  holder: { calls: number };
  reviewer: SignalReviewer;
} {
  const holder = { calls: 0 };
  return {
    holder,
    reviewer: {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        holder.calls += 1;
        return {
          verdicts: bundle.signals.map((signal) => inconclusiveVerdict(signal.signalId)),
          reviewerRefs: ['counting'],
          metadata: {},
        };
      },
    },
  };
}

function captureReviewer(): {
  holder: { calls: number; bundle: ReviewBundle | null };
  reviewer: SignalReviewer;
} {
  const holder = { calls: 0, bundle: null as ReviewBundle | null };
  return {
    holder,
    reviewer: {
      async evaluate({ bundle }): Promise<ReviewOutput> {
        holder.calls += 1;
        holder.bundle = bundle;
        return {
          verdicts: bundle.signals.map((signal) => inconclusiveVerdict(signal.signalId)),
          reviewerRefs: ['capture'],
          metadata: {},
        };
      },
    },
  };
}

function buildRunner(reviewer: SignalReviewer | null) {
  const env = detectorEnvironmentFixture();
  const deps: ConversationDiagnosisDeps = {
    catalog: builtinDiagnosticCatalog,
    reviewer,
    env,
    reviewCache: createReviewCache(),
  };
  const run: ConversationDiagnose = (request) => diagnoseConversation(request, deps);
  return { run, env };
}

describe('review budget', () => {
  it('makes 0 calls on a clean trajectory by default (global discovery opt-in)', async () => {
    // Default: with no rule candidate there is nothing to adjudicate, and global
    // discovery is disabled, so no model call is made.
    const { holder, reviewer } = countingReviewer();
    const { run, env } = buildRunner(reviewer);
    await run({
      trajectory: makeFixtureTrajectory({
        conversationId: 'conv-clean',
        events: [userMessage('u1', 0, 'Say hello.'), assistantMessage('a1', 1, 'Hello!')],
      }),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(holder.calls).toBe(0);
  });

  it('makes 1 discovery call on a clean trajectory under whole_trajectory coverage', async () => {
    // whole_trajectory keeps the model-first behavior: even with no rule
    // candidate, the one call scans the full trajectory to discover issues.
    const { holder, reviewer } = countingReviewer();
    const { run, env } = buildRunner(reviewer);
    await run({
      trajectory: makeFixtureTrajectory({
        conversationId: 'conv-clean',
        events: [userMessage('u1', 0, 'Say hello.'), assistantMessage('a1', 1, 'Hello!')],
      }),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis', reviewerDiscoveryPolicy: 'whole_trajectory' },
    });
    expect(holder.calls).toBe(1);
  });

  it('still makes 1 adjudication call under rule_candidates when a rule fires', async () => {
    const { holder, reviewer } = captureReviewer();
    const { run, env } = buildRunner(reviewer);
    await run({
      trajectory: buildTrajectory(),
      window: { startMs: 0, endMs: 10_000 },
      options: { env, profile: 'reviewed-diagnosis' },
    });
    expect(holder.calls).toBe(1);
    expect(holder.bundle?.discoveryPolicy).toBe('candidates_only');
    expect(holder.bundle?.discoverableCategories).toEqual([]);
  });
});
