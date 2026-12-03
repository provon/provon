import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../trajectory/model.js';
import { isAgentInstructionNode } from '../trajectory/event-roles.js';
import { nodeMatchesStringRef, nodeSpanId } from '../trajectory/evidence-references.js';
import type { ReviewSignalView, EvidenceFact, EvidencePolarity } from './schema.js';
import { EVIDENCE_REQUIREMENTS } from './evidence-requirements.js';
import { assignRoles } from './evidence-roles.js';
import { materializeEvidenceFact, DEFAULT_MAX_FACT_CHARS } from './fact-materialization.js';

/** A trajectory event tagged with its role in one signal's evidence closure. */
export interface RoleTag {
  evidenceRole: string;
  polarity: EvidencePolarity;
}

/** Working state while building one signal's evidence closure. */
export interface ClosureContext {
  signal: ReviewSignalView;
  nodes: readonly DiagnosticTrajectoryEvent[];
  conversation: DiagnosticTrajectory;
  seeds: ReadonlySet<number>;
  candidates: ReadonlySet<number>;
}

export function resolveEvidenceClosure(
  signal: ReviewSignalView,
  trajectory: DiagnosticTrajectory,
): EvidenceFact[] | null {
  const requirement = EVIDENCE_REQUIREMENTS.find(
    (candidate) => candidate.family === signal.reviewFamily,
  );
  if (!requirement) return null;

  const events = trajectory.events;
  const resolvedSeeds = resolveSeedIndexes(signal, events);
  const seeds = reduceRepeatedHandoffSeeds(signal, events, resolvedSeeds);
  if (seeds.size === 0) return null;

  const candidates = expandCandidates({ signal, nodes: events, conversation: trajectory, seeds });
  const context: ClosureContext = {
    signal,
    nodes: events,
    conversation: trajectory,
    seeds,
    candidates,
  };
  const assigned = assignRoles(context);
  for (const index of seeds) {
    if (!assigned.has(index)) {
      assigned.set(index, { evidenceRole: 'seed', polarity: 'neutral' });
    }
  }

  const coveredRoles = new Set([...assigned.values()].map((tag) => tag.evidenceRole));
  for (const role of requirement.roles) {
    if (role.required && !coveredRoles.has(role.role)) return null;
  }

  const maxChars = requirement.maxCharsPerFact || DEFAULT_MAX_FACT_CHARS;
  return [...assigned.keys()]
    .sort((left, right) => left - right)
    .map((index) => materializeEvidenceFact(index, events, assigned.get(index)!, maxChars));
}

function resolveSeedIndexes(
  signal: ReviewSignalView,
  events: readonly DiagnosticTrajectoryEvent[],
): Set<number> {
  const refs = signal.directFactRefs;
  const seeds = new Set<number>();
  for (const ref of refs) {
    if (!ref) continue;
    events.forEach((event, index) => {
      if (nodeMatchesStringRef(event, ref)) seeds.add(index);
    });
  }
  return seeds;
}

function reduceRepeatedHandoffSeeds(
  signal: ReviewSignalView,
  events: readonly DiagnosticTrajectoryEvent[],
  seeds: ReadonlySet<number>,
): Set<number> {
  if (signal.reviewFamily !== 'handoff_outcome') return new Set(seeds);
  const instructions = [...seeds]
    .filter((index) => isAgentInstructionNode(events[index]!))
    .sort((a, b) => (events[a]!.sequence ?? -1) - (events[b]!.sequence ?? -1));
  const responses = [...seeds]
    .filter((index) => events[index]!.kind === 'assistant_message' || events[index]!.isFinalAnswer)
    .sort((a, b) => (events[a]!.sequence ?? -1) - (events[b]!.sequence ?? -1));
  const compact = new Set<number>();
  for (const index of seeds) {
    const event = events[index]!;
    const isInstruction = isAgentInstructionNode(event);
    const isResponse = event.kind === 'assistant_message' || event.isFinalAnswer;
    if (!isInstruction && !isResponse) compact.add(index);
  }
  for (const index of [instructions[0], instructions.at(-1), responses[0], responses.at(-1)]) {
    if (index !== undefined) compact.add(index);
  }
  return compact;
}

function expandCandidates(
  context: Pick<ClosureContext, 'signal' | 'nodes' | 'conversation' | 'seeds'>,
): Set<number> {
  const { signal, nodes, conversation, seeds } = context;
  const candidates = new Set<number>(seeds);
  const goalIndex = conversation.goalEventIndex;
  const finalIndex = conversation.finalAnswerEventIndex;

  switch (signal.reviewFamily) {
    case 'handoff_outcome':
      for (const index of seeds) {
        const event = nodes[index]!;
        if (!isAgentInstructionNode(event)) continue;
        const invokeSpan = nodeSpanId(event);
        if (invokeSpan) {
          const childSpans: string[] = [];
          nodes.forEach((candidate, candidateIndex) => {
            if (candidate.parentSpanId !== invokeSpan) return;
            candidates.add(candidateIndex);
            const span = nodeSpanId(candidate);
            if (span) childSpans.push(span);
          });
          nodes.forEach((candidate, candidateIndex) => {
            if (candidate.parentSpanId && childSpans.includes(candidate.parentSpanId)) {
              candidates.add(candidateIndex);
            }
          });
        }
        const parentSpan = event.parentSpanId;
        if (parentSpan) {
          const parentIndex = nodes.findIndex((candidate) => nodeSpanId(candidate) === parentSpan);
          if (parentIndex >= 0) candidates.add(parentIndex);
        }
      }
      break;
    case 'goal_outcome': {
      if (goalIndex !== null) candidates.add(goalIndex);
      if (finalIndex !== null) candidates.add(finalIndex);
      if (goalIndex !== null && finalIndex !== null) {
        const [lo, hi] = goalIndex < finalIndex ? [goalIndex, finalIndex] : [finalIndex, goalIndex];
        for (let index = lo + 1; index < hi; index += 1) candidates.add(index);
      }
      break;
    }
    case 'numeric_values':
      for (const index of [...candidates]) {
        if (nodes[index]!.kind === 'tool_result') {
          const callIndex = findPairedToolCall(nodes, index);
          if (callIndex >= 0) candidates.add(callIndex);
        }
      }
      break;
    case 'operation_state':
      for (const index of [...candidates]) {
        if (nodes[index]!.kind === 'tool_call') {
          const resultIndex = findPairedToolResult(nodes, index);
          if (resultIndex >= 0) candidates.add(resultIndex);
        } else if (nodes[index]!.kind === 'tool_result' || nodes[index]!.kind === 'error') {
          const callIndex = findPairedToolCall(nodes, index);
          if (callIndex >= 0) candidates.add(callIndex);
        }
      }
      {
        const constraintIndex = nodes.findIndex((event) => event.kind === 'constraint');
        if (constraintIndex >= 0) candidates.add(constraintIndex);
      }
      break;
    case 'provider_interruption':
    case 'claim_evidence_gap':
      if (finalIndex !== null) candidates.add(finalIndex);
      break;
  }
  return candidates;
}

function findPairedToolCall(
  events: readonly DiagnosticTrajectoryEvent[],
  resultIndex: number,
): number {
  const result = events[resultIndex]!;
  if (result.parentSpanId) {
    const bySpan = events.findIndex(
      (event) => event.kind === 'tool_call' && nodeSpanId(event) === result.parentSpanId,
    );
    if (bySpan >= 0) return bySpan;
  }
  const name = result.toolName ?? result.operationName;
  for (let index = resultIndex - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (
      event.kind === 'tool_call' &&
      (!name || event.toolName === name || event.operationName === name)
    ) {
      return index;
    }
  }
  return -1;
}

function findPairedToolResult(
  events: readonly DiagnosticTrajectoryEvent[],
  callIndex: number,
): number {
  const call = events[callIndex]!;
  const callSpan = nodeSpanId(call);
  if (callSpan) {
    const byChild = events.findIndex(
      (event, index) =>
        index > callIndex && event.kind === 'tool_result' && event.parentSpanId === callSpan,
    );
    if (byChild >= 0) return byChild;
  }
  const name = call.toolName ?? call.operationName;
  for (let index = callIndex + 1; index < events.length; index += 1) {
    const event = events[index]!;
    if (
      event.kind === 'tool_result' &&
      (!name || event.toolName === name || event.operationName === name)
    ) {
      return index;
    }
  }
  return -1;
}
