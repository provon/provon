import {
  BUILTIN_CHECK_RULES,
  hashBuiltinCheckRuleId,
  type BuiltinCheckRuleDefinition,
} from '@provon/checks/rules/definitions';
import { detectSignals } from '@provon/checks/conversation-check';
import {
  emptyConversationGenAiSemantics,
  type ConversationMessageRole,
  type ConversationTrajectoryEvidence,
  type ConversationTrajectoryEvent,
} from '@provon/observability/conversation/trajectory';

/**
 * Deterministic, model-free preview for one built-in check rule.
 *
 * The route's "Test this rule" UI sends a tiny sample conversation here. We
 * project the messages into a minimal {@link ConversationTrajectoryEvidence},
 * run the same deterministic detector registry as production, and return only
 * the observations scoped to the rule's category keys. Nothing is persisted and
 * the async backfill/review pipelines are never touched.
 */

export interface CheckRuleDryRunMessage {
  role: ConversationMessageRole | 'runtime_error';
  content: string;
}

export type CheckRuleDryRunObservationStatus = 'published' | 'withheld';

export interface CheckRuleDryRunObservation {
  categoryKey: string;
  findingType: string;
  status: CheckRuleDryRunObservationStatus;
  gateReason: string | null;
  severity: string | null;
  title: string | null;
  detail: string | null;
}

export interface CheckRuleDryRunResult {
  ruleId: string;
  categoryKeys: string[];
  deterministic: true;
  totals: {
    published: number;
    withheld: number;
    cues: number;
  };
  observations: CheckRuleDryRunObservation[];
}

/** Thrown when the supplied rule id does not match a built-in definition. */
export class CheckRuleDryRunRuleNotFoundError extends Error {
  readonly ruleId: string;

  constructor(ruleId: string) {
    super(`Unknown check rule: ${ruleId}`);
    this.name = 'CheckRuleDryRunRuleNotFoundError';
    this.ruleId = ruleId;
  }
}

const DRY_RUN_CONVERSATION_ID = 'check-rule-dry-run';
const DRY_RUN_TRACE_ID = 'trace-check-rule-dry-run';
const DRY_RUN_STARTED_AT_MS = 1_700_000_000_000;

/**
 * Resolve a built-in rule id to its definition. Product rule ids are the
 * project-scoped hashes produced by {@link hashBuiltinCheckRuleId}; the
 * bare definition key is also accepted so the helper stays usable in tests and
 * against key-based identifiers.
 */
export function resolveBuiltinCheckRule(
  ruleId: string,
  projectId?: string,
): BuiltinCheckRuleDefinition | null {
  const byKey = BUILTIN_CHECK_RULES.find((definition) => definition.key === ruleId);
  if (byKey) return byKey;
  if (projectId) {
    return (
      BUILTIN_CHECK_RULES.find(
        (definition) => hashBuiltinCheckRuleId(projectId, definition.key) === ruleId,
      ) ?? null
    );
  }
  return null;
}

/**
 * Build a minimal, fully deterministic trajectory evidence object from the
 * sample messages. Sequence numbers, ids and timestamps derive from message
 * order, so identical inputs always yield identical evidence.
 */
export function buildRuleDryRunEvidence(
  messages: readonly CheckRuleDryRunMessage[],
): ConversationTrajectoryEvidence {
  const events: ConversationTrajectoryEvent[] = messages.map((message, index) => {
    const id = `dry-run-event-${index}`;
    const spanId = `dry-run-span-${index}`;
    const isAssistant = message.role === 'assistant';
    const role = message.role === 'runtime_error' ? null : message.role;
    const genAi = emptyConversationGenAiSemantics();
    if (isAssistant) {
      genAi.content.outputMessages = [{ role: 'assistant', content: message.content }];
    } else if (role) {
      genAi.content.inputMessages = [{ role, content: message.content }];
    }
    return {
      id,
      parentId: null,
      sequence: index,
      kind: role === null ? 'span' : isAssistant ? 'output_message' : 'input_message',
      status: role === null ? 'error' : 'ok',
      title: role === null ? 'Runtime error' : `${role} message`,
      source: {
        kind: role === null ? 'span' : 'message',
        traceId: DRY_RUN_TRACE_ID,
        spanId,
        parentSpanId: null,
      },
      time: {
        startMs: DRY_RUN_STARTED_AT_MS + index,
        endMs: DRY_RUN_STARTED_AT_MS + index + 1,
      },
      genAi,
      mcp: null,
      content: {
        role,
        text: message.content,
        blocks: [{ type: 'text', content: message.content }],
      },
      metadata: {},
    };
  });

  const lastAssistant = [...messages].reverse().find((message) => message.role === 'assistant');
  const lastAssistantIndex = lastAssistant ? messages.lastIndexOf(lastAssistant) : -1;
  const lastAssistantEventId =
    lastAssistantIndex >= 0 ? `dry-run-event-${lastAssistantIndex}` : null;

  return {
    version: 'conversation-trajectory-v2',
    conversationId: DRY_RUN_CONVERSATION_ID,
    traceIds: [DRY_RUN_TRACE_ID],
    rootEventIds: [],
    startedAt: DRY_RUN_STARTED_AT_MS,
    finishedAt: DRY_RUN_STARTED_AT_MS + events.length,
    events,
    goal: null,
    terminal:
      messages.at(-1)?.role === 'runtime_error'
        ? {
            state: 'failed',
            completionMode: 'structured-terminal',
            authoritativeRunEnded: true,
            finalAnswer: null,
          }
        : lastAssistant && lastAssistantEventId
          ? {
              state: 'completed',
              completionMode: 'final-message',
              authoritativeRunEnded: true,
              finalAnswer: { text: lastAssistant.content, eventId: lastAssistantEventId },
            }
          : {
              state: 'unknown',
              finalAnswer: null,
            },
    feedback: [],
    coverage: {
      sampledEventCount: events.length,
      totalEventCount: events.length,
      omittedEventCount: 0,
      omittedSegments: [],
      risk: {
        omittedFinalAnswer: false,
        omittedError: false,
        omittedToolResult: false,
        omittedHandoff: false,
        omittedMutation: false,
        omittedVerification: false,
      },
    },
    totals: {
      traceCount: 1,
      totalCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    },
    metadata: {},
  };
}

/**
 * Run the deterministic detector layer over a sample conversation and project
 * the scoped observations into the dry-run response DTO.
 *
 * This never calls a model, persists anything, or enqueues backfill work.
 */
export function runCheckRuleDryRun(
  ruleId: string,
  messages: readonly CheckRuleDryRunMessage[],
  projectId?: string,
): CheckRuleDryRunResult {
  const definition = resolveBuiltinCheckRule(ruleId, projectId);
  if (!definition) throw new CheckRuleDryRunRuleNotFoundError(ruleId);

  const evidence = buildRuleDryRunEvidence(messages);
  const analysis = detectSignals({}, evidence, { categoryKeys: definition.categoryKeys });
  const { published, withheld, cues } = analysis.detection;

  const observations: CheckRuleDryRunObservation[] = [
    ...published.map((observation) => toDryRunObservation(observation, 'published')),
    ...withheld.map((observation) => toDryRunObservation(observation, 'withheld')),
  ];

  return {
    ruleId,
    categoryKeys: [...definition.categoryKeys],
    deterministic: true,
    totals: {
      published: published.length,
      withheld: withheld.length,
      cues: cues.length,
    },
    observations,
  };
}

function toDryRunObservation(
  observation: {
    categoryKey: string;
    gateReason: string | null;
    severity: string;
    title: string;
    summary: string;
  },
  status: CheckRuleDryRunObservationStatus,
): CheckRuleDryRunObservation {
  return {
    categoryKey: observation.categoryKey,
    // The observation's single finding-type discriminator is its category key.
    findingType: observation.categoryKey,
    status,
    gateReason: observation.gateReason,
    severity: observation.severity ?? null,
    title: observation.title ?? null,
    detail: observation.summary ?? null,
  };
}
