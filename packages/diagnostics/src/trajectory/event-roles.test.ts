import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from './model.js';
import {
  AGENT_LIFECYCLE_KINDS,
  DELEGATE_REPLY_RESULT_KINDS,
  INTERNAL_SPAN_KINDS,
  isAgentInstructionNode,
  isDelegateReplyResult,
  isDelegationInstruction,
  isInvokeAgentSpan,
} from './event-roles.js';

/** Build a minimal node with only the role fields the classifiers read. */
function node(
  kind: DiagnosticTrajectoryEvent['kind'],
  spanType: DiagnosticTrajectoryEvent['spanType'] = null,
) {
  return { kind, spanType } as DiagnosticTrajectoryEvent;
}

describe('OTel GenAI semantic-role classification', () => {
  it('classifies a native invoke_agent span as an instruction, never a reply', () => {
    const n = node('invoke_agent', 'invoke_agent');
    expect(isInvokeAgentSpan(n)).toBe(true);
    expect(isAgentInstructionNode(n)).toBe(true);
    expect(isDelegationInstruction(n)).toBe(true);
    expect(isDelegateReplyResult(n)).toBe(false);
  });

  it('recognises a prose instruction whose spanType was reconstructed to invoke_agent while kind stays assistant_message', () => {
    // This is the #14 core case: the enrichment infers spanType=invoke_agent
    // for a prose delegation but deliberately keeps kind=assistant_message.
    const prose = node('assistant_message', 'invoke_agent');
    expect(isInvokeAgentSpan(prose)).toBe(true);
    expect(isAgentInstructionNode(prose)).toBe(true);
    expect(isDelegationInstruction(prose)).toBe(true);
    // assistant_message IS a legal reply *type* (a native sub-agent output), so
    // the result whitelist alone returns true. The two are separated by pairing
    // ORDER: the instruction-side predicate is checked first and excludes the
    // node before the result whitelist is consulted.
    expect(isDelegateReplyResult(prose)).toBe(true);
    const acceptedAsReply = !isDelegationInstruction(prose) && isDelegateReplyResult(prose);
    expect(acceptedAsReply).toBe(false);
  });

  it('treats create_agent as an agent lifecycle node but not an invoke_agent span', () => {
    const n = node('create_agent');
    expect(isInvokeAgentSpan(n)).toBe(false);
    expect(isAgentInstructionNode(n)).toBe(true);
    expect(AGENT_LIFECYCLE_KINDS.has('create_agent')).toBe(true);
  });

  it('includes invoke_workflow as a delegation instruction but excludes it from agent instructions', () => {
    const n = node('invoke_workflow', 'invoke_workflow');
    expect(isDelegationInstruction(n)).toBe(true);
    expect(isAgentInstructionNode(n)).toBe(false);
  });

  it('accepts only the standard result/output shapes as delegate replies', () => {
    expect(isDelegateReplyResult(node('tool_result'))).toBe(true);
    expect(isDelegateReplyResult(node('tool_message'))).toBe(true);
    expect(isDelegateReplyResult(node('error'))).toBe(true);
    // A plain assistant_message (no invoke_agent span type) is a native
    // sub-agent output candidate.
    expect(isDelegateReplyResult(node('assistant_message'))).toBe(true);
    for (const kind of DELEGATE_REPLY_RESULT_KINDS) {
      expect(INTERNAL_SPAN_KINDS.has(kind)).toBe(false);
    }
  });

  it('never treats internal reasoning/retrieval spans as instructions or replies', () => {
    for (const kind of INTERNAL_SPAN_KINDS) {
      const spanType = kind === 'inference' ? 'inference' : null;
      const n = node(kind, spanType as DiagnosticTrajectoryEvent['spanType']);
      expect(isInvokeAgentSpan(n)).toBe(false);
      expect(isAgentInstructionNode(n)).toBe(false);
      expect(isDelegateReplyResult(n)).toBe(false);
    }
  });
});
