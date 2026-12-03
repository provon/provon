import { describe, expect, it } from 'vitest';
import { conversationTrajectoriesFromSpans } from '@provon/observability/conversation/trajectory-projection';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { diagnoseConversation } from '../../src/diagnosis/index.js';
import { builtinDiagnosticCatalog } from '../../src/detectors/catalog.js';

describe('conversation diagnosis from spans', () => {
  it('diagnoses OTel spans without project context, persistence, or API services', async () => {
    const spans = [
      normalizeTelemetrySpan({
        trace_id: 'trace-1',
        span_id: 'model-input',
        name: 'agent request',
        start_ms: 1_000,
        end_ms: 1_010,
        status: 'ERROR',
        attributes: {
          'gen_ai.operation.name': 'chat',
          'gen_ai.conversation.id': 'conversation-1',
          'gen_ai.input.messages': [{ role: 'user', content: 'Read the configuration file.' }],
        },
      }),
      normalizeTelemetrySpan({
        trace_id: 'trace-1',
        span_id: 'tool-error',
        parent_span_id: 'model-input',
        name: 'read_file',
        start_ms: 1_020,
        end_ms: 1_030,
        status: 'ERROR',
        attributes: {
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.conversation.id': 'conversation-1',
          'gen_ai.tool.name': 'read_file',
          'gen_ai.tool.call.arguments': { path: '/missing/config.json' },
          'gen_ai.tool.call.result': 'ENOENT: file not found',
          'error.type': 'ENOENT',
        },
      }),
    ];
    const trajectory = conversationTrajectoriesFromSpans(spans)[0]!;
    const result = await diagnoseConversation(
      {
        trajectory,
        window: {
          startMs: trajectory.startedAt,
          endMs: trajectory.finishedAt ?? trajectory.startedAt + 1,
          conversationIds: [trajectory.conversationId],
        },
        options: { profile: 'rule-signals' },
      },
      { catalog: builtinDiagnosticCatalog },
    );

    expect(result.findings.some((finding) => finding.categoryKey === 'runtime-interruption')).toBe(
      true,
    );
  });
});
