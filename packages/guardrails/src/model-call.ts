/** A typed question for a decision model (System One choice/noul/score shape). */
export interface GuardrailDecisionQuestion {
  type: 'choice' | 'noul' | 'score';
  instructions: string;
  criteria?: Readonly<Record<string, string>>;
}

/**
 * Typed decision review for decision models. `state` is the reviewed content;
 * `questions` are named and answered back under the same names.
 */
export interface GuardrailDecisionRequest {
  state: string;
  questions: Readonly<Record<string, GuardrailDecisionQuestion>>;
  /** Answer key whose `choice` is the allow/block verdict. Defaults to "verdict". */
  verdictQuestion?: string;
  /** Optional answer key whose `choice` is the matched category. */
  categoryQuestion?: string;
}

export interface GuardrailModelRequest {
  /**
   * Gateway model route. An empty value resolves to the project's default
   * decision model, so model-backed rules use the decision model by default.
   */
  model: string;
  messages: readonly { role: 'system' | 'user' | 'assistant'; content: string }[];
  /**
   * Typed questions used when the resolved model is a decision model. Text
   * models use `messages` instead; capability routing belongs to the caller.
   */
  decision?: GuardrailDecisionRequest;
  jsonMode?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}
export type InvokeGuardrailModel = (input: GuardrailModelRequest) => Promise<string>;

/**
 * Resolves the project's default checker model. Model-backed rules that do not
 * name a model fall back to it, which is the project's decision model.
 */
export async function defaultCheckerModel(services: {
  resolveDefaultModel?: () => Promise<string | null>;
}): Promise<string | null> {
  if (!services.resolveDefaultModel) return null;
  try {
    const model = await services.resolveDefaultModel();
    return model?.trim() || null;
  } catch {
    return null;
  }
}
