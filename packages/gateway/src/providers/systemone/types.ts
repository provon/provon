/**
 * TypeSafe System One decision protocol shapes.
 *
 * Decision models answer named, typed questions about a `state`; they do not
 * generate text. Liquid AI, Fastino, and Typesafe all expose this protocol, with
 * provider-specific base URLs and model ids.
 */

export type SystemOneQuestionType = 'noul' | 'choice' | 'score';

export interface SystemOneQuestion {
  type: SystemOneQuestionType | string;
  instructions: unknown;
  criteria?: unknown;
}

export interface SystemOneRequest {
  model: string;
  state?: unknown;
  questions: Record<string, SystemOneQuestion>;
}

export interface SystemOneNoulAnswer {
  type: 'noul';
  noul: number;
}

export interface SystemOneChoiceAnswer {
  type: 'choice';
  choice: string;
  probabilities: Record<string, number>;
  confidence?: number;
}

export interface SystemOneScoreAnswer {
  type: 'score';
  score: number;
  legend?: Record<string, string>;
  probabilities: Record<string, number>;
  confidence?: number;
}

export interface SystemOneGenericAnswer {
  type: string;
  [key: string]: unknown;
}

export type SystemOneAnswer =
  | SystemOneNoulAnswer
  | SystemOneChoiceAnswer
  | SystemOneScoreAnswer
  | SystemOneGenericAnswer;

export interface SystemOneUsage {
  input_tokens?: number;
  output_tokens?: number;
  cost?: number;
}

export interface SystemOneResponse {
  model: string;
  answers: Record<string, SystemOneAnswer>;
  usage?: SystemOneUsage;
}
