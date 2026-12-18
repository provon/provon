/**
 * Shared node-kind sets used across detectors.
 *
 * These were previously duplicated in 4-5 detector files. Centralising them
 * means a new execution kind (e.g. a custom span type) is added in one place.
 */

import type { DiagnosticTrajectoryEvent } from './model.js';

/** Node kinds that represent agent execution steps (not pure messages). */
export const EXECUTION_NODE_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'inference',
  'embeddings',
  'retrieval',
  'create_agent',
  'invoke_agent',
  'invoke_workflow',
  'span',
  'event',
  'tool_call',
  'tool_result',
  'error',
]);

/** Node kinds that are message-type (user/assistant/tool message), excluded from structural matching. */
export const MESSAGE_NODE_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'user_message',
  'assistant_message',
  'tool_message',
]);

/**
 * Node kinds that can carry a negative tool/retrieval result even without a
 * `toolName` (used to decide whether a node is eligible as a "negative result"
 * anchor). Previously inlined as `['tool_result','retrieval','error']` in
 * negative-tool-result-ignored.
 */
export const NEGATIVE_TOOL_RESULT_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'tool_result',
  'retrieval',
  'error',
]);

// ---------------------------------------------------------------------------
// OTel GenAI semantic-role classification
//
// The normalization layer (`trajectory/projection.ts`) maps raw OpenTelemetry
// GenAI spans/messages onto the standard DiagnosticTrajectoryEvent shape. The sets below
// express the OTel GenAI *semantic roles* detectors reason about — the caller's
// delegation instruction, the tool invocation, and the delegate's result/output
// — so the role classification is defined once against the standard instead of
// being re-derived (with slightly different wording) in each detector.
//
// Reference: OpenTelemetry GenAI semantic conventions, `gen_ai.operation.name`
// (chat / execute_tool / invoke_agent / invoke_workflow / create_agent /
// retrieval / ...), the `execute_tool` span, and the `invoke_agent` span.
// ---------------------------------------------------------------------------

/**
 * Span types that mark the caller's delegation *instruction* side: the caller
 * invoking an agent. A prose instruction whose `spanType` the enrichment
 * inferred as `invoke_agent` (while leaving its `kind` as `assistant_message`)
 * is recognised here too, so identification never relies on `kind` alone.
 */
export const DELEGATION_INSTRUCTION_SPAN_TYPES: ReadonlySet<
  NonNullable<DiagnosticTrajectoryEvent['spanType']>
> = new Set(['invoke_agent']);

/**
 * Kinds that represent a delegation/agent-orchestration instruction side
 * (caller -> agent/workflow), per the OTel GenAI agent spans.
 */
export const DELEGATION_INSTRUCTION_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set(
  ['invoke_agent', 'create_agent', 'invoke_workflow'],
);

/**
 * The only standard shapes that can carry a delegated agent's *result/output*
 * (its reply). Per OTel GenAI:
 *  - agent invoked as a tool -> an `execute_tool` result span carrying
 *    `gen_ai.tool.call.result`, projected to `tool_result`;
 *  - native sub-agent -> its output message (`assistant_message`/`tool_message`);
 *  - a terminal failure -> `error`.
 * Internal reasoning/retrieval spans are deliberately NOT results.
 */
export const DELEGATE_REPLY_RESULT_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'tool_result',
  'assistant_message',
  'tool_message',
  'error',
]);

/**
 * Internal bookkeeping spans (the orchestrator's own reasoning, retrieval, or
 * an untyped span/event): never a delegate's answer to an instruction.
 */
export const INTERNAL_SPAN_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'inference',
  'embeddings',
  'retrieval',
  'span',
  'event',
]);

/** True when the node is the caller's delegation-instruction side. */
export function isDelegationInstruction(node: DiagnosticTrajectoryEvent): boolean {
  if (node.spanType && DELEGATION_INSTRUCTION_SPAN_TYPES.has(node.spanType)) return true;
  return DELEGATION_INSTRUCTION_KINDS.has(node.kind);
}

/**
 * True when the node is specifically an `invoke_agent` delegation, identified
 * by `spanType` (not `kind`). The enrichment can reconstruct a prose
 * instruction's `spanType` to `invoke_agent` while leaving its `kind` as
 * `assistant_message`; matching `kind === 'invoke_agent'` would miss those.
 * Native `invoke_agent` spans report the same span type. This is the precise
 * predicate for enumerating agent delegations (it does not include
 * `create_agent`/`invoke_workflow`, which are different operations).
 */
export function isInvokeAgentSpan(node: DiagnosticTrajectoryEvent): boolean {
  return !!node.spanType && DELEGATION_INSTRUCTION_SPAN_TYPES.has(node.spanType);
}

/**
 * The runtime-designated root agent span is the conversation's own main agent.
 * It uses the same `invoke_agent` operation name as a child delegation, but it is
 * not a caller-to-subagent handoff: treating its descendant tool failures as a
 * delegate response attributes ordinary root-agent work to a subagent.
 *
 * The fact layer marks the authoritative root with an explicit completion
 * contract in event metadata. A parentless `invoke_agent` without that marker
 * may be a standalone/synthetic delegation and remains eligible; reconstructed
 * delegation instructions usually remain `assistant_message` nodes.
 */
export function isRootAgentSpan(node: DiagnosticTrajectoryEvent): boolean {
  if (node.kind !== 'invoke_agent' || node.parentSpanId !== null) return false;
  return (
    node.metadata.completionMode === 'final-message' ||
    node.metadata.completionMode === 'structured-terminal' ||
    node.metadata.completionMode === 'either'
  );
}

/** True when the node represents a child-agent invocation rather than the root agent. */
export function isSubagentInvocationSpan(node: DiagnosticTrajectoryEvent): boolean {
  return isInvokeAgentSpan(node) && !isRootAgentSpan(node);
}

/** Kind-level agent lifecycle/instruction operations (OTel GenAI agent spans). */
export const AGENT_LIFECYCLE_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'invoke_agent',
  'create_agent',
]);

/**
 * True when the node is an agent instruction/lifecycle node: a native
 * `invoke_agent`/`create_agent` span, OR a prose instruction whose `spanType`
 * the enrichment reconstructed to `invoke_agent` (kind stays `assistant_message`).
 * This is the standard predicate for "an instruction addressed to an agent";
 * it deliberately excludes `invoke_workflow`.
 */
export function isAgentInstructionNode(node: DiagnosticTrajectoryEvent): boolean {
  return isInvokeAgentSpan(node) || AGENT_LIFECYCLE_KINDS.has(node.kind);
}

/** True when the node can carry a delegate's standard result/output (its reply). */
export function isDelegateReplyResult(node: DiagnosticTrajectoryEvent): boolean {
  return DELEGATE_REPLY_RESULT_KINDS.has(node.kind);
}
