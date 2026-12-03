import type { CodingAgent } from '../types.js';
import { antigravityCli } from './antigravity-cli.js';
import { claudeCode } from './claude-code.js';
import { codex } from './codex.js';
import { deepseekHarness } from './deepseek-harness.js';
import { hermes } from './hermes.js';
import { kimiCode } from './kimi-code.js';
import { openclaw } from './openclaw.js';
import { opencode } from './opencode.js';
import { pi } from './pi.js';

/** Supported coding agents, in catalog order. */
export const codingAgents: CodingAgent[] = [
  claudeCode,
  antigravityCli,
  codex,
  pi,
  deepseekHarness,
  opencode,
  hermes,
  openclaw,
  kimiCode,
];

const agentById = new Map(codingAgents.map((agent) => [agent.id, agent]));

export function getAgentById(id: string): CodingAgent | undefined {
  return agentById.get(id);
}

export const SUPPORTED_AGENT_IDS = codingAgents.map((agent) => agent.id);
