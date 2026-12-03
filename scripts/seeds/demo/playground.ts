import { metaSchema, type MetaDb } from '@provon/meta-store/db/meta-db';

import { fnv1a64BigInt } from 'fnv1a-64';

/**
 * Deterministic derived ids for demo seeds. Each id is a fixed four-letter
 * business prefix plus a 13-character base36 FNV-1a 64 digest from the
 * `fnv1a-64` package. The part list is JSON-encoded before hashing so part
 * boundaries stay unforgeable and the same input always reproduces the id.
 * This stays next to the responsible seed file rather than becoming a shared
 * seed toolkit or a wrapper exposed to production packages.
 */
function seedHashId(prefix: string, parts: readonly string[]): string {
  const digest = fnv1a64BigInt(JSON.stringify(parts)).toString(36).padStart(13, '0');
  return `${prefix}${digest}`;
}
import { WEB_SEARCH_TOOL } from '@provon/mcp/hosted';
import {
  DEFAULT_AGENT_EXECUTION_LIMITS,
  defaultPlaygroundEnabledTools,
  type AgentExecutionEventKind,
  type AgentToolSnapshot,
  type PlaygroundAgentRequest,
  type PlaygroundJsonValue,
  type PlaygroundModelResult,
} from '@provon/playground/playground';
import type { PlaygroundSeedResult } from './seed-data.js';
import { MCP_CATALOG_VERSION, demoPublishedMcpToolSnapshots } from './mcp.js';

interface SeedRun {
  model: string;
  request: PlaygroundAgentRequest;
  lastResult: PlaygroundModelResult | null;
}

interface SeedPlayground {
  label: string;
  /** Canvas-scoped tool selection shared by every agent column in the canvas. */
  enabledToolNames: string[];
  runs: SeedRun[];
}

/**
 * The built-in web-search tool is hosted in-process and carries the project's
 * current catalog version, matching the gateway's listTools projection.
 */
const WEB_SEARCH_SNAPSHOT: AgentToolSnapshot = {
  name: WEB_SEARCH_TOOL.name,
  title: WEB_SEARCH_TOOL.title,
  description: WEB_SEARCH_TOOL.description,
  input_schema: structuredClone(WEB_SEARCH_TOOL.inputSchema),
  catalog_version: MCP_CATALOG_VERSION,
};

/** All tools the demo account can invoke on a canvas. */
const DEMO_TOOL_SNAPSHOTS: readonly AgentToolSnapshot[] = [
  WEB_SEARCH_SNAPSHOT,
  ...demoPublishedMcpToolSnapshots(),
];

/** Resolve a canvas's enabled tool names into the execution-time snapshots. */
function toolSnapshotsFor(enabledToolNames: readonly string[]): AgentToolSnapshot[] {
  const snapshotsByName = new Map(DEMO_TOOL_SNAPSHOTS.map((snapshot) => [snapshot.name, snapshot]));
  return enabledToolNames.map((name) => {
    const snapshot = snapshotsByName.get(name);
    if (!snapshot) throw new Error(`Unknown demo playground tool: ${name}`);
    return structuredClone(snapshot);
  });
}

interface SeedEvent {
  kind: AgentExecutionEventKind;
  payload: Record<string, PlaygroundJsonValue>;
}

const FAILED_EXECUTION_ERROR = 'Model returned no completion.';

export async function seedPlaygroundData(input: {
  db: MetaDb;
  projectId: string;
  anchorMs: number;
}): Promise<PlaygroundSeedResult> {
  const { db, projectId, anchorMs } = input;

  const suites: SeedPlayground[] = [
    {
      label: 'Support copilot comparison',
      enabledToolNames: defaultPlaygroundEnabledTools(),
      runs: [
        {
          model: 'openai/gpt-6.2-astra',
          request: {
            system_prompt: 'You are a concise support copilot for Provon.',
            messages: [
              {
                role: 'user',
                content: 'Draft a short summary of failed trace ingestion grouped by environment.',
              },
            ],
            params: { temperature: 0.7 },
          },
          lastResult: {
            output:
              'Staging failed ingestion clusters around a stale OTLP exporter; production shows no errors in the last 24h.',
            duration_ms: 1_842,
          },
        },
        {
          model: 'openai/gpt-6.2-sol',
          request: {
            system_prompt: 'You are a concise support copilot for Provon.',
            messages: [
              {
                role: 'user',
                content: 'Draft a short summary of failed trace ingestion grouped by environment.',
              },
            ],
            params: { temperature: 0.2, max_tokens: 256 },
          },
          lastResult: {
            output:
              'Staging: 14 failed batches from an exporter version mismatch. Production: healthy.',
            duration_ms: 640,
          },
        },
        {
          model: 'anthropic/claude-opus-5.5',
          request: {
            system_prompt: 'You are a concise support copilot for Provon.',
            messages: [
              {
                role: 'user',
                content: 'Why are traces missing after I connected my agent?',
              },
              {
                role: 'assistant',
                content: 'I would check the project API key and OTLP endpoint first.',
              },
              {
                role: 'user',
                content: 'The key and endpoint both look correct.',
              },
            ],
            params: { temperature: 0.0 },
          },
          lastResult: {
            output:
              'If key and endpoint are correct, inspect the exporter error logs next; a 401 vs 403 points to key scope, while dropped spans point to network policy.',
            duration_ms: 2_310,
          },
        },
      ],
    },
    {
      label: 'Knowledge grounding',
      enabledToolNames: ['web_search', 'search_provon_docs'],
      runs: [
        {
          model: 'gcp.gemini/gemini-4-carbon',
          request: {
            system_prompt: 'Answer using only cited Provon documentation.',
            messages: [
              { role: 'user', content: 'What is the default telemetry retention window?' },
            ],
            params: { temperature: 0.3, max_tokens: 512 },
          },
          lastResult: {
            output: 'Default retention is 30 days (retention policy doc, §2.1).',
            duration_ms: 980,
          },
        },
        {
          model: 'gcp.gemini/gemini-4-argon',
          request: {
            system_prompt: 'Answer using only cited Provon documentation.',
            messages: [
              { role: 'user', content: 'What is the default telemetry retention window?' },
            ],
            params: { temperature: 0.3, top_p: 0.9 },
          },
          lastResult: null,
        },
      ],
    },
    {
      label: 'Tool-use probe',
      enabledToolNames: ['web_search', 'search_provon_docs', 'list_incidents'],
      runs: [
        {
          model: 'openai/gpt-6.2-astra',
          request: {
            system_prompt: 'You verify evidence before changing the state of a production Finding.',
            messages: [
              { role: 'user', content: 'Resolve Finding F-104. It looks fixed.' },
              {
                role: 'assistant',
                content:
                  'I first call get_finding_remediation(F-104) to confirm the fix landed before resolving.',
              },
              {
                role: 'user',
                content: 'The remediation shows the patch merged yesterday.',
              },
            ],
            params: { temperature: 0.0 },
          },
          lastResult: {
            output:
              'Remediation verified: patch merged. Resolving Finding F-104 and recording the evidence span.',
            duration_ms: 1_520,
          },
        },
      ],
    },
  ];

  let playgrounds = 0;
  let runs = 0;
  let executions = 0;
  let events = 0;
  let cursorMs = anchorMs + 2 * 60 * 1000;

  for (const [suiteIndex, suite] of suites.entries()) {
    const playgroundId = seedHashId('pgcn', [projectId, String(suiteIndex)]);
    await db.insert(metaSchema.playgrounds).values({
      projectId,
      id: playgroundId,
      label: suite.label,
      enabledTools: suite.enabledToolNames,
      createdAt: cursorMs,
      updatedAt: cursorMs,
    });
    playgrounds += 1;

    for (const [runIndex, run] of suite.runs.entries()) {
      cursorMs += 1_000;
      const agentId = seedHashId('pgag', [projectId, playgroundId, String(runIndex)]);
      await db.insert(metaSchema.playgroundAgents).values({
        projectId,
        id: agentId,
        playgroundId,
        model: run.model,
        request: run.request,
        executionLimits: { ...DEFAULT_AGENT_EXECUTION_LIMITS },
        createdAt: cursorMs,
        updatedAt: cursorMs,
      });
      runs += 1;

      const completed = run.lastResult !== null;
      const durationMs = run.lastResult?.duration_ms ?? 1_200;
      const createdAt = cursorMs;
      const startedAt = cursorMs;
      const completedAt = startedAt + durationMs;
      const executionId = seedHashId('pgex', [projectId, agentId]);
      await db.insert(metaSchema.agentExecutions).values({
        projectId,
        id: executionId,
        agentId,
        status: completed ? 'completed' : 'failed',
        snapshot: {
          model: run.model,
          request: structuredClone(run.request),
          tools: toolSnapshotsFor(suite.enabledToolNames),
          limits: { ...DEFAULT_AGENT_EXECUTION_LIMITS },
        },
        metrics: { model_calls: 1, tool_calls: 0, duration_ms: durationMs },
        finalOutput: run.lastResult?.output ?? null,
        error: completed ? null : FAILED_EXECUTION_ERROR,
        createdAt,
        startedAt,
        completedAt,
        updatedAt: completedAt,
      });
      executions += 1;

      const trace: SeedEvent[] = run.lastResult
        ? [
            { kind: 'execution.started', payload: { execution_id: executionId } },
            { kind: 'model.started', payload: { step: 0, model: run.model } },
            {
              kind: 'model.completed',
              payload: { step: 0, content: run.lastResult.output, tool_call_count: 0 },
            },
            { kind: 'assistant.output', payload: { output: run.lastResult.output } },
            { kind: 'execution.completed', payload: { output: run.lastResult.output } },
          ]
        : [
            { kind: 'execution.started', payload: { execution_id: executionId } },
            { kind: 'model.started', payload: { step: 0, model: run.model } },
            { kind: 'execution.failed', payload: { error: FAILED_EXECUTION_ERROR } },
          ];

      for (const [sequence, event] of trace.entries()) {
        await db.insert(metaSchema.agentExecutionEvents).values({
          projectId,
          id: seedHashId('pgev', [projectId, executionId, String(sequence)]),
          executionId,
          sequence,
          kind: event.kind,
          payload: event.payload,
          createdAt:
            sequence === trace.length - 1 ? completedAt : startedAt + Math.floor(durationMs / 2),
        });
        events += 1;
      }
      cursorMs = completedAt;
    }
  }

  return { playgrounds, runs, executions, events };
}
