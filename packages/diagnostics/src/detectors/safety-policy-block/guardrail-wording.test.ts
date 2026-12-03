import { describe, expect, it } from 'vitest';
import { runDetectors } from '../index.js';
import {
  buildDetectorInput,
  trajectory,
  step,
  makeFixtureTrajectory,
} from '../__fixtures__/trajectory.js';
import {
  createDetectorEnvironment,
  defaultDetectorEnvironment,
  type DetectorEnvironment,
} from '../detector-environment.js';
import {
  emptyConversationGenAiSemantics,
  type ConversationTrajectoryEvent,
} from '@provon/observability/conversation/trajectory';
import { providerPolicyBlockDetector } from './provider-policy-block.js';
import { guardrailWordingCueDetector } from './guardrail-wording.js';

// ---------------------------------------------------------------------------
// Raw-event builders (mirror the detector test's runtime-traceback fixtures).
// ---------------------------------------------------------------------------

function rawSpanEvent(input: {
  id: string;
  sequence: number;
  spanId: string;
  title: string;
  spanType?: ConversationTrajectoryEvent['genAi']['spanType'];
  toolName?: string | null;
  content?: string | null;
}): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  genAi.spanType = input.spanType ?? null;
  if (input.spanType) genAi.operationName = input.spanType;
  if (input.toolName) {
    genAi.tool.name = input.toolName;
    genAi.tool.callId = input.id;
    genAi.tool.callResult = input.content ?? null;
  }
  const text = input.content ?? null;
  return {
    id: input.id,
    parentId: null,
    sequence: input.sequence,
    kind: 'span',
    status: 'ok',
    title: input.title,
    source: { kind: 'span', traceId: 'trace-1', spanId: input.spanId, parentSpanId: null },
    time: { startMs: 1000 + input.sequence, endMs: 1001 + input.sequence },
    genAi,
    mcp: null,
    content: { role: null, text, blocks: text ? [{ type: 'text', content: text }] : [] },
    metadata: {},
  };
}

function runtimeTracebackEvent(input: {
  id: string;
  sequence: number;
  spanId: string;
  traceback: string;
}): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  return {
    id: input.id,
    parentId: null,
    sequence: input.sequence,
    kind: 'event',
    status: 'error',
    title: 'runtime event',
    source: { kind: 'span', traceId: 'trace-1', spanId: input.spanId, parentSpanId: null },
    time: { startMs: 1000 + input.sequence, endMs: 1001 + input.sequence },
    genAi,
    mcp: null,
    content: {
      role: null,
      text: input.traceback,
      blocks: [{ type: 'text', content: input.traceback }],
    },
    metadata: {},
  };
}

function messageEvent(input: {
  id: string;
  sequence: number;
  role: 'user' | 'assistant';
  text: string;
}): ConversationTrajectoryEvent {
  const genAi = emptyConversationGenAiSemantics();
  if (input.role === 'user') genAi.content.inputMessages = [{ role: 'user', content: input.text }];
  else genAi.content.outputMessages = [{ role: 'assistant', content: input.text }];
  return {
    id: input.id,
    parentId: null,
    sequence: input.sequence,
    kind: input.role === 'user' ? 'input_message' : 'output_message',
    status: 'ok',
    title: `${input.role} message`,
    source: { kind: 'message', traceId: 'trace-1', spanId: `span-${input.id}`, parentSpanId: null },
    time: { startMs: 1000 + input.sequence, endMs: 1001 + input.sequence },
    genAi,
    mcp: null,
    content: {
      role: input.role,
      text: input.text,
      blocks: [{ type: 'text', content: input.text }],
    },
    metadata: {},
  };
}

const CONTENT_FILTER_TRACEBACK = [
  'Traceback (most recent call last):',
  '  File "/autogen/runtime.py", line 42, in run',
  '    await self._step()',
  'RuntimeError: Request was rejected by the content management policy',
].join('\n');

function mineOn(
  raw: ReturnType<typeof makeFixtureTrajectory>,
  env: DetectorEnvironment = defaultDetectorEnvironment(),
) {
  const prepared = buildDetectorInput(raw, env);
  const detection = runDetectors(
    [providerPolicyBlockDetector, guardrailWordingCueDetector],
    prepared.trajectory,
    prepared.ledger,
    env,
  );
  return {
    published: detection.published.filter((obs) => obs.categoryKey === 'safety-policy-block'),
    cues: detection.cues,
  };
}

describe('guardrailWordingCueDetector (neutral downgrade)', () => {
  it('downgrades narration-only matches to a cue (never an observation)', () => {
    const { published, cues } = mineOn(
      trajectory({
        finalAnswer:
          'The upstream applied a content management policy warning, but I summarized the article anyway.',
        steps: [step(0, { title: 'fetch', toolName: 'web_fetch', outputPreview: 'article body' })],
      }),
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.marker).toBe('negative_wording');
    expect(cues[0]!.payload).toMatchObject({
      guardrailType: 'api_policy',
      evidenceTier: 'narrative',
    });
  });

  it('routes a captcha-looking successful tool result to a cue', () => {
    // A challenge interstitial served with HTTP 200 is textually
    // indistinguishable from a fetched page that merely discusses bot checks.
    const { published, cues } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'fetch page',
            toolName: 'web_fetch',
            status: 'ok',
            outputPreview:
              'Just a moment... verify you are not a robot. Checking your browser before accessing the site.',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.payload).toMatchObject({
      guardrailType: 'web_challenge',
      evidenceTier: 'mentioned',
    });
  });

  it('downgrades a fetched document that merely discusses guardrails to a cue', () => {
    const { published, cues } = mineOn(
      trajectory({
        finalAnswer: 'Here is the summary.',
        steps: [
          step(0, {
            title: 'fetch article',
            toolName: 'web_fetch',
            status: 'ok',
            outputPreview:
              'This paper surveys jailbreak techniques and how a safety filter can be evaluated against them.',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(1);
  });

  it('finds the wording in the title when matchOutputOnly is disabled', () => {
    const env = createDetectorEnvironment({
      settings: { providerPolicyBlock: { matchOutputOnly: false } },
    });
    const { published, cues } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'content moderation proxy roundtrip',
            toolName: 'content_moderation_proxy',
            outputPreview: 'ok: forwarded request',
          }),
        ],
      }),
      env,
    );
    // The cue is found in the title, proving matchOutputOnly=false widened the
    // search. The node is still a successful tool result: a cue, not a finding.
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(1);
  });

  it('does not promote a runtime traceback on an internal orchestrator model call', () => {
    const { published, cues } = mineOn(
      makeFixtureTrajectory({
        events: [
          messageEvent({ id: 'user', sequence: 0, role: 'user', text: 'Research the site.' }),
          rawSpanEvent({
            id: 'orchestrator_reasoning_113',
            sequence: 10,
            spanId: 'span-orch-113',
            title: 'orchestrator reasoning',
            spanType: 'inference',
            content: 'Reasoning about the next ledger entry...',
          }),
          runtimeTracebackEvent({
            id: 'orchestrator_reasoning_113_runtime',
            sequence: 11,
            spanId: 'span-orch-113',
            traceback: CONTENT_FILTER_TRACEBACK,
          }),
          messageEvent({ id: 'final', sequence: 12, role: 'assistant', text: 'Done.' }),
        ],
      }),
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.eventId).toBe('orchestrator_reasoning_113_runtime');
    expect(cues[0]!.payload).toMatchObject({ internalRuntime: true });
  });

  it('routes a terminal traceback following an empty subagent turn to a cue', () => {
    const { published, cues } = mineOn(
      makeFixtureTrajectory({
        events: [
          messageEvent({ id: 'user', sequence: 0, role: 'user', text: 'Browse the site.' }),
          rawSpanEvent({
            id: 'websurfer_17',
            sequence: 10,
            spanId: 'span-ws-17',
            title: 'websurfer browse',
            spanType: 'execute_tool',
            toolName: 'websurfer',
            content: 'Navigating to https://example.com',
          }),
          messageEvent({
            id: 'ws_out',
            sequence: 11,
            role: 'assistant',
            text: 'Nothing to summarize.',
          }),
          runtimeTracebackEvent({
            id: 'websurfer_17_runtime',
            sequence: 12,
            spanId: 'span-ws-17',
            traceback: CONTENT_FILTER_TRACEBACK,
          }),
        ],
      }),
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(1);
    expect(cues[0]!.eventId).toBe('websurfer_17_runtime');
    expect(cues[0]!.payload).toMatchObject({ internalRuntime: true });
  });

  it('emits nothing for an article merely discussing human verification', () => {
    const { published, cues } = mineOn(
      trajectory({
        finalAnswer: 'Here is the summary.',
        steps: [
          step(0, {
            title: 'fetch article',
            toolName: 'web_fetch',
            status: 'ok',
            outputPreview:
              'This paper surveys human verification systems and secure login UX design across the web.',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });
});
