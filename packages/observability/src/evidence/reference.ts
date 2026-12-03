export type EvidenceNodeKind =
  | 'user_goal'
  | 'constraint'
  | 'system_message'
  | 'user_message'
  | 'assistant_message'
  | 'tool_message'
  | 'inference'
  | 'embeddings'
  | 'retrieval'
  | 'create_agent'
  | 'invoke_agent'
  | 'invoke_workflow'
  | 'span'
  | 'event'
  | 'tool_call'
  | 'tool_result'
  | 'error'
  | 'final_answer';

export interface EvidenceQuote {
  kind: EvidenceNodeKind | 'model_review';
  title: string | null;
  eventId: string | null;
  spanId: string | null;
  stepIndex: number | null;
  blockPath?: string | null;
  quote: string;
}

export interface EvidenceLocation {
  conversationId: string | null;
  eventId: string | null;
  traceId: string | null;
  spanId: string | null;
  stepIndex: number | null;
  blockPath?: string | null;
  source: 'message' | 'span' | 'derived' | 'model_review';
  quotes: EvidenceQuote[];
  coverage?: {
    sampledStepCount: number;
    totalStepCount: number;
    omittedStepCount: number;
  };
}

export interface EvidenceWindow {
  startMs: number;
  endMs: number;
  conversationIds?: readonly string[];
}

export type EvidenceReferenceKind = 'trace' | 'span' | 'conversation' | 'finding' | 'aggregate';

export interface EvidenceReference {
  kind: EvidenceReferenceKind;
  ref: string;
  title: string | null;
  summary: string | null;
  url: string | null;
  location?: EvidenceLocation | null;
  metadata: Record<string, unknown>;
}
