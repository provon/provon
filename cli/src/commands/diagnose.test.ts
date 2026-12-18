import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli.js';

/** Join captured stdout chunks and parse the CLI JSON envelope. `JSON.parse`
 * yields `unknown`; each call site supplies its expected envelope type argument
 * and backs it with `toMatchObject`/equality assertions, so no `as unknown as`
 * or `never` cast masks a missing field. */
function jsonOutput<T extends Record<string, unknown>>(chunks: string[]): T {
  const parsed: unknown = JSON.parse(chunks.join(''));
  return parsed as T;
}

describe('provon diagnose commands', () => {
  it('diagnoses a Provon span source without API authentication', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-diagnose-source-'));
    const tracePath = join(tempDir, 'spans.jsonl');
    try {
      await writeFile(
        tracePath,
        diagnosticSourceSpans('runtime-error')
          .map((span) => JSON.stringify(span))
          .join('\n'),
      );
      const chunks: string[] = [];
      const code = await runCli(['diagnose', tracePath, '--mode', 'rule-signals'], {
        env: {},
        stdout: (chunk) => chunks.push(chunk),
        stderr: () => undefined,
      });

      expect(code).toBe(0);
      const output = jsonOutput<{
        data: {
          status: string;
          capability: {
            profile: string;
            outputKind: string;
            semanticReview: boolean;
            causalAdjudication: boolean;
            rootCauseSelection: boolean;
          };
          source: { inputFormat: string };
          summary: { findingCount: number; spanCount: number; leadQueueCount: number };
          funnel: {
            profile: string;
            publication: { publishedCount: number };
            review?: { reviewedCount: number };
          };
          findings: Array<{ categoryKey: string }>;
        };
      }>(chunks).data;
      expect(output).toMatchObject({
        status: 'completed',
        capability: {
          profile: 'rule-signals',
          outputKind: 'signals',
          semanticReview: false,
          causalAdjudication: true,
          rootCauseSelection: false,
        },
        source: { inputFormat: 'provon-spans' },
        summary: { spanCount: 2 },
      });
      expect(output.summary.findingCount).toBeGreaterThan(0);
      // Rule-signals performs no semantic model review: the whole review layer is absent.
      expect(output.funnel.review).toBeUndefined();
      expect(output.funnel.publication.publishedCount).toBeGreaterThan(0);
      expect(output.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            categoryKey: 'runtime-interruption',
          }),
        ]),
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('applies CLI thresholds and exposes withheld assessments', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-diagnose-threshold-'));
    const tracePath = join(tempDir, 'spans.jsonl');
    try {
      await writeFile(
        tracePath,
        diagnosticSourceSpans('runtime-error')
          .map((span) => JSON.stringify(span))
          .join('\n'),
      );
      const chunks: string[] = [];
      const code = await runCli(
        [
          'diagnose',
          tracePath,
          '--mode',
          'rule-signals',
          '--min-score',
          '0.9',
          '--include-assessments',
        ],
        { env: {}, stdout: (chunk) => chunks.push(chunk), stderr: () => undefined },
      );

      expect(code).toBe(0);
      const output = jsonOutput<{
        data: {
          summary: { findingCount: number };
          signalAssessments: Array<{ decision: { status: string; reason?: string } }>;
        };
      }>(chunks).data;
      expect(output.summary.findingCount).toBe(0);
      expect(output.signalAssessments).toContainEqual(
        expect.objectContaining({
          decision: { status: 'withheld', reason: 'score_below_min' },
        }),
      );
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('finalizes source-based diagnosis with a response from the current Agent model', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'provon-diagnose-agent-'));
    const tracePath = join(tempDir, 'spans.jsonl');
    const responsePath = join(tempDir, 'review.json');
    try {
      await writeFile(
        tracePath,
        diagnosticSourceSpans('missing-verification')
          .map((span) => JSON.stringify(span))
          .join('\n'),
      );
      const firstChunks: string[] = [];
      const firstCode = await runCli(
        ['diagnose', tracePath, '--mode', 'reviewed-diagnosis', '--rule', 'task-fulfillment'],
        {
          env: {},
          stdout: (chunk) => firstChunks.push(chunk),
          stderr: () => undefined,
        },
      );
      expect(firstCode).toBe(0);
      const first = jsonOutput<{
        data: {
          status: string;
          capability: { profile: string; outputKind: string; semanticReview: boolean };
          reviewQueue: Array<{
            conversationId: string;
            facts: Array<{ factId: string }>;
            signals: Array<{ signalId: string }>;
            signalEvidenceLinks: Array<{ signalId: string; factId: string }>;
          }>;
        };
      }>(firstChunks).data;
      expect(first.status).toBe('needs_review');
      expect(first.capability).toMatchObject({
        profile: 'reviewed-diagnosis',
        outputKind: 'diagnosis',
        semanticReview: true,
      });
      const request = first.reviewQueue[0]!;
      const signal = request.signals[0]!;
      const supportingFactIds = request.signalEvidenceLinks
        .filter((link) => link.signalId === signal.signalId)
        .map((link) => link.factId);
      expect(supportingFactIds.length).toBeGreaterThan(0);
      await writeFile(
        responsePath,
        JSON.stringify({
          conversationId: request.conversationId,
          output_text: JSON.stringify({
            verdicts: [
              {
                signalId: signal.signalId,
                disposition: 'confirmed',
                supportingFactIds,
                contradictingFactIds: [],
                causalRole: 'root_cause',
                parentSignalId: null,
                findingStatement: 'The required verification step was not completed.',
                caseAssessment: 'supported_issue_present',
                missingFactIds: [],
                normalExplanation: null,
                normalExplanationRuledOut: true,
                evidenceSufficiency: 'sufficient',
              },
            ],
          }),
        }),
      );

      const finalChunks: string[] = [];
      const finalCode = await runCli(
        [
          'diagnose',
          tracePath,
          '--mode',
          'reviewed-diagnosis',
          '--rule',
          'task-fulfillment',
          '--review-response',
          responsePath,
        ],
        {
          env: {},
          stdout: (chunk) => finalChunks.push(chunk),
          stderr: () => undefined,
        },
      );
      expect(finalCode).toBe(0);
      const final = jsonOutput<{
        data: {
          status: string;
          findings: Array<{ categoryKey: string }>;
          reviewQueue: unknown[];
        };
      }>(finalChunks).data;
      expect(final.status).toBe('completed');
      expect(final.reviewQueue).toEqual([]);
      expect(final.findings.length).toBeGreaterThan(0);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

function diagnosticSourceSpans(
  scenario: 'runtime-error' | 'missing-verification',
): Array<Record<string, unknown>> {
  const traceId = `trace-${scenario}`;
  const conversationId = `conversation-${scenario}`;
  const root = {
    trace_id: traceId,
    span_id: 'root-input',
    name: 'agent request',
    start_ms: 1_000,
    end_ms: 1_010,
    status: scenario === 'runtime-error' ? 'ERROR' : 'OK',
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.conversation.id': conversationId,
      'gen_ai.input.messages': [
        {
          role: 'user',
          content:
            scenario === 'runtime-error'
              ? 'Read the configuration file.'
              : 'Apply the fix. You must verify and test before finishing.',
        },
      ],
    },
  };
  const tool =
    scenario === 'runtime-error'
      ? {
          trace_id: traceId,
          span_id: 'tool-error',
          parent_span_id: 'root-input',
          name: 'read_file',
          start_ms: 1_020,
          end_ms: 1_030,
          status: 'ERROR',
          attributes: {
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.conversation.id': conversationId,
            'gen_ai.tool.name': 'read_file',
            'gen_ai.tool.call.arguments': { path: '/missing/config.json' },
            'gen_ai.tool.call.result': 'ENOENT: file not found',
            'error.type': 'ENOENT',
          },
        }
      : {
          trace_id: traceId,
          span_id: 'apply-patch',
          parent_span_id: 'root-input',
          name: 'apply_patch',
          start_ms: 1_020,
          end_ms: 1_030,
          status: 'OK',
          attributes: {
            'gen_ai.operation.name': 'execute_tool',
            'gen_ai.conversation.id': conversationId,
            'gen_ai.tool.name': 'apply_patch',
            'gen_ai.tool.call.arguments': { patch: '*** Update File: src/app.ts' },
            'gen_ai.tool.call.result': 'Patch applied',
          },
        };
  if (scenario === 'runtime-error') return [root, tool];
  return [
    root,
    tool,
    {
      trace_id: traceId,
      span_id: 'final-answer',
      parent_span_id: 'root-input',
      name: 'agent response',
      start_ms: 1_040,
      end_ms: 1_050,
      status: 'OK',
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.conversation.id': conversationId,
        'gen_ai.output.messages': [{ role: 'assistant', content: 'Done, I applied the fix.' }],
      },
    },
  ];
}
