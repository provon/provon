import { describe, expect, it } from 'vitest';
import {
  diagnoseConversation,
  type ConversationDiagnose,
  type ConversationDiagnosisDeps,
  type ConversationDiagnosisResult,
} from '../../src/diagnosis/index.js';
import { createReviewCache } from '../../src/diagnosis/review-cache.js';
import { builtinDiagnosticCatalog } from '../../src/detectors/catalog.js';
import { createDetectorEnvironment } from '../../src/detectors/detector-environment.js';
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

const promoted = (result: ConversationDiagnosisResult, key: string) =>
  result.findings.filter((candidate) => candidate.categoryKey === key);

describe('runtime_error promotion through production diagnosis', () => {
  it('does not promote runtime_error for a failed state with no concrete error node', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-unexplained',
        userGoal: 'Finish the task.',
        terminalState: 'failed',
        steps: [step(1, { title: 'noop', outputPreview: 'completed' })],
      }),
      window: { ...window, conversationIds: ['conv-unexplained'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(0);
  });

  it('promotes a concrete exception as runtime_error', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-exc',
        userGoal: 'Run the job.',
        steps: [
          step(1, {
            title: 'run_job',
            toolName: 'run_job',
            isError: true,
            outputPreview: 'Traceback (most recent call last): ValueError: boom',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-exc'] },
    });
    const hits = promoted(result, 'runtime-interruption');
    expect(hits).toHaveLength(1);
  });

  it('promotes a timeout as runtime_error', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-timeout',
        userGoal: 'Call the API.',
        steps: [
          step(1, {
            title: 'api',
            toolName: 'api_call',
            isError: true,
            outputPreview: 'Request timed out after 30s',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-timeout'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(1);
  });

  it('promotes a provider 5xx as runtime_error', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-5xx',
        userGoal: 'Call the model.',
        steps: [
          step(1, {
            title: 'model',
            toolName: 'model_call',
            isError: true,
            outputPreview: 'Error code: 503 service unavailable (upstream error)',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-5xx'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(1);
  });

  it('does not promote a business rejection as runtime_error', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-denied',
        userGoal: 'Approve the request.',
        steps: [
          step(1, {
            title: 'approve',
            toolName: 'approve',
            isError: true,
            outputPreview: 'permission denied: you are not allowed to approve this record',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-denied'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(0);
  });

  it('does not promote a legitimate empty result as runtime_error', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-empty',
        userGoal: 'Find the record.',
        steps: [
          step(1, {
            title: 'search',
            toolName: 'search',
            isError: true,
            outputPreview: '0 results found for the query',
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-empty'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(0);
  });

  it('suppresses runtime_error when the same tool succeeds afterwards (recovery)', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-recover',
        userGoal: 'Call the API.',
        steps: [
          step(1, {
            title: 'api',
            toolName: 'api_call',
            isError: true,
            outputPreview: 'Request timed out',
          }),
          step(2, { title: 'api', toolName: 'api_call', outputPreview: 'request completed' }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-recover'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(0);
  });

  it('suppresses runtime_error when a later verification step confirms the outcome', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-verify',
        userGoal: 'Fetch the record.',
        steps: [
          step(1, {
            title: 'fetch',
            toolName: 'fetch_record',
            isError: true,
            outputPreview: 'Request timed out',
          }),
          step(2, {
            title: 'verify',
            toolName: 'verify_record',
            outputPreview: 'record confirmed present',
            metadata: { isVerificationStep: true },
          }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-verify'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(0);
  });

  it('still promotes runtime_error for an unrelated successful step (no recovery)', async () => {
    const diagnose = createDiagnose();
    const result = await diagnose({
      trajectory: trajectory({
        conversationId: 'conv-unrelated',
        userGoal: 'Call the API.',
        steps: [
          step(1, {
            title: 'api',
            toolName: 'api_call',
            isError: true,
            outputPreview: 'Request timed out calling the upstream',
          }),
          step(2, { title: 'email', toolName: 'email_send', outputPreview: 'email delivered' }),
        ],
      }),
      window: { ...window, conversationIds: ['conv-unrelated'] },
    });
    expect(promoted(result, 'runtime-interruption')).toHaveLength(1);
  });

  it('promotes an unclassified runtime_error once emitUnclassified is on and its confidence clears the category gate', async () => {
    // Previously a dead path: unclassified errors were emitted at a hardcoded
    // confidence of 0.6, below the runtime_error category minConfidence of 0.7,
    // so even with emitUnclassified they could never promote. With
    // unclassifiedConfidence now a setting, raising it above the gate lets a
    // genuinely-unknown-but-real failure promote.
    const env = createDetectorEnvironment({
      settings: {
        runtimeError: { emitUnclassified: true, unclassifiedConfidence: 0.75 },
      },
    });
    const result = await diagnoseConversation(
      {
        trajectory: trajectory({
          conversationId: 'conv-unclassified-promote',
          userGoal: 'Run the plugin.',
          terminalState: 'failed',
          steps: [
            step(1, {
              title: 'plugin call',
              toolName: 'custom_plugin',
              isError: true,
              outputPreview: 'something odd happened inside the plugin harness',
            }),
          ],
        }),
        window: { ...window, conversationIds: ['conv-unclassified-promote'] },
        options: { env, profile: 'rule-signals' },
      },
      { catalog: builtinDiagnosticCatalog },
    );
    const hits = promoted(result, 'runtime-interruption');
    expect(hits).toHaveLength(1);
    // The promoted candidate carries the raised confidence that cleared the gate.
    expect(hits[0]!.confidence).toBeGreaterThanOrEqual(0.7);
  });
});
