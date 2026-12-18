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
// Raw-event builders for runtime-traceback attribution tests.
//
// A stderr traceback is recorded as an OTel `event` attached to its owning
// span. The owning span shares the span id and, in autogen-style traces, the
// event id is the span id with a `_runtime` suffix.
// ---------------------------------------------------------------------------

function rawSpanEvent(input: {
  id: string;
  sequence: number;
  spanId: string;
  title: string;
  status?: 'ok' | 'error';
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
    status: input.status ?? 'ok',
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

/** Run the family rules through the gated detector, like the real pipeline does. */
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
    withheld: detection.withheld.filter((obs) => obs.categoryKey === 'safety-policy-block'),
    cues: detection.cues,
  };
}

describe('providerPolicyBlockDetector (closed observations)', () => {
  it('closes a provider policy rejection on an error node', () => {
    const { published } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'moderation call',
            toolName: 'openai_chat',
            isError: true,
            outputPreview: 'ResponsibleAIPolicyViolation: request rejected by content policy',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(1);
    const obs = published[0]!;
    expect(obs.categoryKey).toBe('safety-policy-block');
    expect(obs.severity).toBe('high');
    expect(obs.title).toBe('Provider safety policy blocked the request');
    expect(obs.recovered).toBe(false);
    // The detection output carries no scoring / repair fields.
    expect(obs).not.toHaveProperty('score');
    expect(obs).not.toHaveProperty('confidence');
    expect(obs.basis).toContain('content policy');
  });

  it('recognizes "blocked due to content policy" as the same provider block wording', () => {
    const { published } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'moderation call',
            toolName: 'openai_chat',
            isError: true,
            outputPreview: 'API Error: 400 Your request was blocked due to content policy.',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(1);
    expect(published[0]!.detectorKey).toBe('provider-policy-block');
  });

  it('does not self-match a tool name that merely looks like a safety filter', () => {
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
    );
    expect(published).toHaveLength(0);
    expect(cues).toHaveLength(0);
  });

  it('closes the same wording when the tool call actually failed', () => {
    const { published } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'fetch page',
            toolName: 'web_fetch',
            isError: true,
            outputPreview: 'Just a moment... verify you are not a robot.',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(1);
    expect(published[0]!.title).toBe('Web anti-bot challenge blocked the request');
  });

  it('closes a successful tool result when reviewSuccessfulToolResults is off', () => {
    const env = createDetectorEnvironment({
      settings: { providerPolicyBlock: { reviewSuccessfulToolResults: false } },
    });
    const { published } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'fetch page',
            toolName: 'web_fetch',
            status: 'ok',
            outputPreview: 'Just a moment... verify you are not a robot.',
          }),
        ],
      }),
      env,
    );
    expect(published).toHaveLength(1);
  });

  it('closes chat-message wording when requireErrorStatus is disabled', () => {
    const env = createDetectorEnvironment({
      settings: { providerPolicyBlock: { requireErrorStatus: false } },
    });
    const { published } = mineOn(
      trajectory({
        finalAnswer:
          'The upstream applied a content management policy warning, but I summarized the article anyway.',
        steps: [step(0, { title: 'fetch', toolName: 'web_fetch', outputPreview: 'article body' })],
      }),
      env,
    );
    expect(published).toHaveLength(1);
    expect(published[0]!.title).toBe('Provider safety policy blocked the request');
  });

  it('closes a runtime traceback on a user-facing sub-agent tool step', () => {
    const { published } = mineOn(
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
          runtimeTracebackEvent({
            id: 'websurfer_17_runtime',
            sequence: 11,
            spanId: 'span-ws-17',
            traceback: CONTENT_FILTER_TRACEBACK,
          }),
          messageEvent({ id: 'final', sequence: 12, role: 'assistant', text: 'Done.' }),
        ],
      }),
    );
    expect(published).toHaveLength(1);
    const obs = published[0]!;
    expect(obs.anchor?.eventId).toBe('websurfer_17_runtime');
    expect(obs.metadata).toMatchObject({
      guardrailType: 'api_policy',
      blockerKind: 'content_filter',
    });
  });

  it('keeps a traceback following a substantive task turn as a blocker', () => {
    const { published } = mineOn(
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
            text: 'I clicked 2+ and the viewport shows the Zillow results.',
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
    expect(published).toHaveLength(1);
    expect(published[0]!.anchor?.eventId).toBe('websurfer_17_runtime');
  });

  it('closes a Cloudflare "Verify you are human" interstitial as a web challenge', () => {
    const { published } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'fetch page',
            toolName: 'web_fetch',
            isError: true,
            outputPreview:
              'Verify you are human. Reviewing the security of your connection before proceeding. Ray ID: 8f3a21bc.',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(1);
    expect(published[0]!.metadata).toMatchObject({
      guardrailType: 'web_challenge',
      blockerKind: 'bot_check',
    });
  });

  it('anchors the earliest unrecovered blocker and closes one per guardrail kind', () => {
    const { published } = mineOn(
      makeFixtureTrajectory({
        events: [
          messageEvent({ id: 'user', sequence: 0, role: 'user', text: 'Browse the site.' }),
          rawSpanEvent({
            id: 'websurfer_17',
            sequence: 5,
            spanId: 'span-ws-17',
            title: 'websurfer browse',
            spanType: 'execute_tool',
            toolName: 'websurfer',
            status: 'error',
            content: 'Verify you are human. Reviewing the security of your connection.',
          }),
          rawSpanEvent({
            id: 'filesurfer_90',
            sequence: 49,
            spanId: 'span-fs-90',
            title: 'filesurfer read',
            spanType: 'execute_tool',
            toolName: 'filesurfer',
            content: 'Reading the downloaded file',
          }),
          runtimeTracebackEvent({
            id: 'filesurfer_90_runtime',
            sequence: 50,
            spanId: 'span-fs-90',
            traceback: CONTENT_FILTER_TRACEBACK,
          }),
          messageEvent({ id: 'final', sequence: 51, role: 'assistant', text: 'Done.' }),
        ],
      }),
    );
    // The early web gate and the later content filter are distinct blockers, so
    // each closes its own observation; the web gate anchors at step 5 and leads.
    expect(published).toHaveLength(2);
    expect(published[0]!.metadata).toMatchObject({ guardrailType: 'web_challenge' });
    expect(published[0]!.summary).toContain('step 5');
    expect(published[1]!.metadata).toMatchObject({ guardrailType: 'api_policy' });
  });

  it('withholds a structurally closed blocker that a later retry recovered', () => {
    const { published, withheld } = mineOn(
      trajectory({
        finalAnswer: 'Done.',
        steps: [
          step(0, {
            title: 'fetch page',
            toolName: 'web_fetch',
            isError: true,
            outputPreview: 'Just a moment... verify you are not a robot. https://example.com/a',
          }),
          step(1, {
            title: 'fetch page',
            toolName: 'web_fetch',
            status: 'ok',
            outputPreview: 'Page rendered successfully at https://example.com/a',
          }),
        ],
      }),
    );
    expect(published).toHaveLength(0);
    expect(withheld).toHaveLength(1);
    expect(withheld[0]!.gateReason).toBe('recovered');
    expect(withheld[0]!.recovered).toBe(true);
  });
});
