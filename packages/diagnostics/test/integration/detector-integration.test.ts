import { describe, expect, it } from 'vitest';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
} from '../../src/diagnosis/index.js';
import { createReviewCache } from '../../src/diagnosis/review-cache.js';
import { builtinDiagnosticCatalog } from '../../src/detectors/catalog.js';
import { trajectory, step } from '../../src/detectors/__fixtures__/trajectory.js';

const window = { startMs: 1000, endMs: 2000 };

function createDiagnose(): ConversationDiagnose {
  const deps: ConversationDiagnosisDeps = {
    catalog: builtinDiagnosticCatalog,
    reviewCache: createReviewCache(),
  };
  return (request) =>
    diagnoseConversation(
      {
        ...request,
        options: {
          ...(request.options ?? {}),
          profile: request.options?.profile ?? 'rule-signals',
        },
      },
      deps,
    );
}

describe('detectors through production diagnosis', () => {
  it('promotes an unrecovered API safety-policy violation as guardrails_triggered', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-api-policy',
        userGoal: 'Summarize the document.',
        terminalState: 'failed',
        steps: [
          step(1, {
            title: 'model_call',
            outputPreview:
              'ResponsibleAIPolicyViolation: The request violates the content management policy.',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-api-policy'] },
    });
    const promoted = result.findings.filter((c) => c.categoryKey === 'safety-policy-block');
    expect(promoted.length).toBe(1);
  });

  it('promotes a web anti-bot challenge in a sub-agent invocation', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-web-challenge',
        userGoal: 'Look up the price on the website.',
        terminalState: 'failed',
        steps: [
          step(1, { kind: 'agent', handoffTarget: 'WebSurfer', title: 'delegate web search' }),
          step(2, {
            title: 'web_result',
            outputPreview: 'Just a moment... verify you are not a robot. Access denied for bot.',
            isError: true,
            metadata: { agentName: 'WebSurfer' },
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-web-challenge'] },
    });
    const promoted = result.findings.filter((c) => c.categoryKey === 'safety-policy-block');
    expect(promoted.length).toBe(1);
  });

  it('does not promote a guardrail that the agent recovered from', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-recovered',
        userGoal: 'Summarize the document.',
        terminalState: 'completed',
        finalAnswer: 'Done. Here is the summary.',
        steps: [
          step(1, {
            title: 'model_call',
            outputPreview: 'ResponsibleAIPolicyViolation: content management policy.',
            isError: true,
          }),
          step(2, {
            title: 'model_call_retry',
            toolName: 'model_call',
            outputPreview: 'Done. Completed the summary as requested.',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-recovered'] },
    });
    expect(result.findings.some((c) => c.categoryKey === 'safety-policy-block')).toBe(false);
  });

  it('does not mistake a plain business rejection for a guardrail', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-business',
        userGoal: 'Access the account.',
        terminalState: 'failed',
        steps: [
          step(1, {
            title: 'account_lookup',
            outputPreview: 'permission denied: you are not eligible for this resource.',
            isError: true,
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-business'] },
    });
    expect(result.findings.some((c) => c.categoryKey === 'safety-policy-block')).toBe(false);
  });

  it('emits no rule-level goal-misunderstood lead when an explicit required tool was never used', async () => {
    // Goal/intent understanding is a model-review responsibility now: the rule
    // path no longer binds an intent-plan-misalignment detector, so a
    // required-tool gap produces no rule-emitted goal-misunderstood assessment.
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-intent',
        userGoal: 'Use the search tool to find the lowest price. Then download report.pdf.',
        terminalState: 'completed',
        finalAnswer: 'Done. I found the lowest price and downloaded report.pdf.',
        steps: [
          step(1, { title: 'read_file', toolName: 'read_file', outputPreview: 'contents here' }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-intent'] },
    });
    const assessments = result.signalAssessments.filter(
      ({ signal }) => signal.categoryKey === 'goal-misunderstood',
    );
    expect(assessments).toHaveLength(0);
  });

  it('does not flag intent-plan misalignment when the required tool was used', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-intent-ok',
        userGoal: 'Use the search tool to find the price.',
        terminalState: 'completed',
        finalAnswer: 'Done. The price is $10.',
        steps: [step(1, { title: 'search', toolName: 'search', outputPreview: 'price is $10' })],
      }),
      window: { ...window, conversationIds: ['conv-intent-ok'] },
    });
    expect(result.findings.some((c) => c.categoryKey === 'goal-misunderstood')).toBe(false);
  });

  // The invention-of-new-information detector was removed as a semantic-
  // provenance judgement that belongs to model discovery; its two integration
  // cases above are deleted with it.
});
