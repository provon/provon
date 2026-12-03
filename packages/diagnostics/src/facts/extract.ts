import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../trajectory/projection.js';
import type { CompiledLexicon } from '../lexicon/types.js';
import type {
  ConversationFacts,
  EntityState,
  StatePreconditionFact,
  FactVocabulary,
  ToolOperationFact,
} from './types.js';
import { compileVocabulary } from './vocabulary.js';
import {
  dedupeBy,
  normalizedAction,
  normalizedField,
  parseJson,
  structuredValue,
  visitRecords,
} from './util.js';

export function extractConversationFacts(
  trajectory: DiagnosticTrajectory,
  lexicon: CompiledLexicon,
): ConversationFacts {
  const vocab = compileVocabulary(lexicon);
  return {
    operations: toolOperations(trajectory),
    claims: trajectory.events
      .filter(
        (event) =>
          event.kind === 'assistant_message' &&
          event.role === 'assistant' &&
          Boolean(event.content?.trim()),
      )
      .map((event) => ({ event, text: event.content!.trim() })),
    statePreconditions: statePreconditions(trajectory, vocab),
  };
}

function toolOperations(trajectory: DiagnosticTrajectory): ToolOperationFact[] {
  const events = trajectory.events.filter(
    (item) => item.kind === 'tool_call' || item.kind === 'tool_result',
  );
  const callEvents = events.filter((event) => event.toolInteractionKind === 'call');
  const resultEvents = events.filter((event) => event.toolInteractionKind === 'result');

  // Call ids are supposed to be unique, but some sources reuse one across two
  // different calls. Count reuse so operation keys stay distinct and so results
  // can be assigned one-to-one rather than collapsing onto a single key.
  const callIdCounts = new Map<string, number>();
  for (const event of callEvents) {
    const callId = toolSemantics(event).callId;
    if (callId) callIdCounts.set(callId, (callIdCounts.get(callId) ?? 0) + 1);
  }

  const usedResults = new Set<DiagnosticTrajectoryEvent>();
  const operations: ToolOperationFact[] = [];

  // Pair each call with the nearest later, not-yet-used result carrying the
  // same call id (stable chronological matching; never merge duplicate ids).
  for (const call of callEvents) {
    const sem = toolSemantics(call);
    let matched: DiagnosticTrajectoryEvent | null = null;
    if (sem.callId) {
      for (const result of resultEvents) {
        if (usedResults.has(result)) continue;
        if ((result.sequence ?? Infinity) <= (call.sequence ?? -Infinity)) continue;
        if (toolSemantics(result).callId === sem.callId) {
          matched = result;
          break;
        }
      }
    }
    if (matched) usedResults.add(matched);
    operations.push(buildOperation(call, matched, callIdCounts));
  }

  // Results without a preceding call stand alone as their own operation.
  for (const result of resultEvents) {
    if (usedResults.has(result)) continue;
    operations.push(buildOperation(null, result, callIdCounts));
  }

  return operations.sort(
    (a, b) =>
      Math.min(a.call?.sequence ?? Infinity, a.result?.sequence ?? Infinity) -
      Math.min(b.call?.sequence ?? Infinity, b.result?.sequence ?? Infinity),
  );
}

function buildOperation(
  call: DiagnosticTrajectoryEvent | null,
  result: DiagnosticTrajectoryEvent | null,
  callIdCounts: ReadonlyMap<string, number>,
): ToolOperationFact {
  const anchor = call ?? result;
  if (!anchor) throw new Error('operation requires a call or result event');
  const sem = toolSemantics(call ?? result!);
  const name = sem.name ?? anchor.toolName ?? anchor.title;
  const reused = sem.callId ? (callIdCounts.get(sem.callId) ?? 0) > 1 : false;
  const key = sem.callId
    ? reused
      ? `call:${sem.callId}:${anchor.sequence ?? anchor.eventId}`
      : `call:${sem.callId}`
    : `${normalizedAction(name)}:${anchor.sequence ?? anchor.eventId}`;
  const resultSem = result ? toolSemantics(result) : null;
  return {
    key,
    name,
    callId: sem.callId,
    call,
    result,
    arguments: call
      ? structuredValue(toolSemantics(call).arguments ?? parseJson(call.inputPreview))
      : null,
    value: resultSem ? structuredValue(resultSem.result ?? parseJson(result!.outputPreview)) : null,
  };
}

function toolSemantics(event: DiagnosticTrajectoryEvent): {
  name: string | null;
  callId: string | null;
  arguments: unknown;
  result: unknown;
} {
  return {
    name: event.toolName,
    callId: event.toolCallId,
    arguments: event.toolArguments,
    result: event.toolResult,
  };
}

function statePreconditions(
  trajectory: DiagnosticTrajectory,
  vocab: FactVocabulary,
): StatePreconditionFact[] {
  const out: StatePreconditionFact[] = [];
  for (const event of trajectory.events.filter(
    (item) => item.kind === 'system_message' && item.content,
  )) {
    for (const sentence of event.content!.split(/(?<=[.!?])\s+|\n+/)) {
      for (const re of vocab.statePreconditionRes) {
        const match = sentence.match(re);
        if (!match?.[1] || !match[2] || !match[3]) continue;
        out.push({
          sourceEvent: event,
          action: normalizedAction(match[1]),
          field: normalizedField(match[2]),
          allowedValue: match[3].trim().toLocaleLowerCase(),
        });
      }
    }
  }
  return dedupeBy(out, (item) => `${item.action}:${item.field}:${item.allowedValue}`);
}

export function entityStates(operations: readonly ToolOperationFact[]): EntityState[] {
  const out: EntityState[] = [];
  for (const operation of operations) {
    visitRecords(operation.value, [], (value, path) => {
      const idEntry = Object.entries(value).find(
        ([key, item]) =>
          (key === 'id' || key.endsWith('_id')) &&
          (typeof item === 'string' || typeof item === 'number'),
      );
      if (!idEntry) return;
      const fields: Record<string, string | number | boolean> = {};
      for (const [key, item] of Object.entries(value)) {
        if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
          fields[normalizedField(key)] = item;
        }
      }
      out.push({ id: String(idEntry[1]), path, fields, operation });
    });
  }
  return out;
}
