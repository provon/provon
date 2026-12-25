/**
 * Browser-side read models for observability list views.
 *
 * These are the projections the Workbench API client returns after decoding
 * wire summaries from `@provon/observability/trace-summary/read-model`. They
 * live next to the client because the client owns their shape; observability
 * view logic and Svelte components consume them read-only.
 */
import type { TraceStatus } from '@provon/observability/conversation/trace-snapshot';
import type { OTelUser } from '@provon/telemetry-schema';

export interface TraceListItem {
  key: string;
  traceId: string | null;
  rootSpanId: string | null;
  rootSpanName: string;
  startedAt: number;
  durationMs: number | null;
  status: TraceStatus;
  spanCount: number;
  errorSpanCount: number;
  totalCost: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  environments: string[];
  types: string[];
  models: string[];
  providers: string[];
  agents: string[];
  workflows: string[];
  guardrailRules: string[];
  userId: string | null;
  userHash: string | null;
  conversationId: string | null;
  inputPreview: string | null;
  outputPreview: string | null;
  firstIngestedAt: number | null;
  lastIngestedAt: number | null;
  updatedAt: number | null;
}

/** One conversation (session), rolled up from its traces. */
export interface ConversationListItem {
  key: string;
  conversationId: string | null;
  status: TraceStatus;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  totalCostUsd: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  traceCount: number;
  spanCount: number;
  errorSpanCount: number;
  models: string[];
  userIds: string[];
  inputPreview: string | null;
  outputPreview: string | null;
  firstIngestedAt: number | null;
  lastIngestedAt: number | null;
  updatedAt: number | null;
}

export interface UserSummary {
  id: string;
  displayId: string;
  identified: boolean;
  user: OTelUser | null;
  traceIds: string[];
  conversationIds: string[];
  spanCount: number;
  errorSpanCount: number;
  firstSeen: number;
  lastSeen: number;
  totalCost: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  attributeKeys: string[];
  status: TraceStatus;
  models: string[];
  environments?: string[];
  traceCount?: number;
  conversationCount?: number;
  firstIngestedAt?: number | null;
  lastIngestedAt?: number | null;
  updatedAt?: number | null;
}
