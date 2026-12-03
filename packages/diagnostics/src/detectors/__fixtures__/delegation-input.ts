import type { ConversationTrajectoryEvent } from '@provon/observability/conversation/trajectory';
import { projectDiagnosticTrajectory } from '../../trajectory/projection.js';
import { buildLedger } from '../../facts/ledger.js';
import { defaultDetectorEnvironment } from '../detector-environment.js';
import type { DetectorEnvironment, DetectorInput } from '../types.js';
import { assistantMessage, invokeAgent, makeFixtureTrajectory, userMessage } from './trajectory.js';

export interface DetectorInputFixtureOptions {
  conversationId?: string;
  env?: DetectorEnvironment;
}

export function detectorInputFromEvents(
  events: ConversationTrajectoryEvent[],
  options: DetectorInputFixtureOptions = {},
): DetectorInput {
  const conversationId = options.conversationId ?? 'conv-fixture';
  const env = options.env ?? defaultDetectorEnvironment();
  const trajectory = makeFixtureTrajectory({ conversationId, events });
  const diagnosticTrajectory = projectDiagnosticTrajectory(trajectory, env);

  return {
    trajectory: diagnosticTrajectory,
    ledger: buildLedger(diagnosticTrajectory, env),
    env,
  };
}

export function agentResponse(
  id: string,
  sequence: number,
  agentName: string,
  text: string,
  status: 'ok' | 'error' = 'ok',
): ConversationTrajectoryEvent {
  const event = assistantMessage(id, sequence, text, status);
  return {
    ...event,
    title: `${agentName} response`,
    genAi: {
      ...event.genAi,
      agent: { ...event.genAi.agent, name: agentName },
    },
  };
}

export { assistantMessage, invokeAgent, userMessage };
