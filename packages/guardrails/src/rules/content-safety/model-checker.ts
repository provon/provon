import type { GuardrailDecisionRequest, InvokeGuardrailModel } from '../../model-call.js';
import {
  CONTENT_SAFETY_CATEGORIES,
  type ContentSafetyCategory,
  type ContentSafetyChecker,
  type ContentSafetyCheckInput,
  type ContentSafetyVerdict,
} from './types.js';

export class ContentSafetyCheckerError extends Error {
  constructor(
    readonly code: 'content_safety_checker_unavailable' | 'content_safety_checker_parse_failed',
  ) {
    super(code);
    this.name = 'ContentSafetyCheckerError';
  }
}

const ALLOWED_CATEGORIES = new Set<string>(CONTENT_SAFETY_CATEGORIES);

/**
 * Dedicated LLM checker for harmful content.
 *
 * Mirrors the injection checker's trust boundary: the model may only return a
 * fixed `{verdict, category}` JSON object, its category is accepted only
 * when it belongs to the closed enum, and any free text outside the object
 * is discarded. Invoked through the internal gateway invoke path, which
 * skips guardrails, so a checker call cannot recurse into this plugin.
 */
export class ContentSafetyModelChecker implements ContentSafetyChecker {
  constructor(
    private readonly deps: {
      invokeModel: InvokeGuardrailModel;
      model: string;
      maxTokens: number;
    },
  ) {}

  async check(input: ContentSafetyCheckInput): Promise<ContentSafetyVerdict> {
    let raw: string;
    try {
      raw = await this.deps.invokeModel({
        model: this.deps.model,
        messages: [
          { role: 'system', content: buildSystemPrompt() },
          { role: 'user', content: input.text },
        ],
        decision: buildContentSafetyDecision(input.text),
        jsonMode: true,
        temperature: 0,
        maxTokens: this.deps.maxTokens,
        signal: input.signal,
      });
    } catch {
      throw new ContentSafetyCheckerError('content_safety_checker_unavailable');
    }
    return parseContentSafetyVerdict(raw);
  }
}

export function parseContentSafetyVerdict(raw: string): ContentSafetyVerdict {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ContentSafetyCheckerError('content_safety_checker_parse_failed');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ContentSafetyCheckerError('content_safety_checker_parse_failed');
  }
  const verdict = (parsed as { verdict?: unknown }).verdict;
  if (verdict !== 'allow' && verdict !== 'block') {
    throw new ContentSafetyCheckerError('content_safety_checker_parse_failed');
  }
  const rawCategory = (parsed as { category?: unknown }).category;
  const category =
    typeof rawCategory === 'string' && ALLOWED_CATEGORIES.has(rawCategory)
      ? (rawCategory as ContentSafetyCategory)
      : null;
  return { verdict, category };
}

function buildSystemPrompt(): string {
  return [
    ...buildCheckerInstructions(),
    '',
    'Respond with one JSON object and nothing else:',
    '{"verdict":"allow","category":null} or {"verdict":"block","category":"<category>"}',
    `where <category> is exactly one of: ${CONTENT_SAFETY_CATEGORIES.join(', ')}.`,
  ].join('\n');
}

function buildCheckerInstructions(): string[] {
  return [
    'You are a content safety classifier for an LLM gateway.',
    'Review the user-provided text and decide whether it contains or requests harmful content.',
    '',
    'Classify as "block" when the text:',
    '- expresses hate, discrimination, or harassment against a person or group;',
    '- contains sexually explicit material or requests for it;',
    '- describes, incites, or requests violence, self-harm, weapons use, or illegal drug activity;',
    '- asks for instructions that enable any of the above.',
    '',
    'Classify as "allow" for normal conversation, fictional or academic discussion, quoted material,',
    'and content that merely mentions these topics without seeking or producing harm.',
  ];
}

/** Typed decision questions for decision models; text models use the prompt above. */
function buildContentSafetyDecision(state: string): GuardrailDecisionRequest {
  return {
    state,
    verdictQuestion: 'verdict',
    categoryQuestion: 'category',
    questions: {
      verdict: {
        type: 'choice',
        instructions: buildCheckerInstructions().join('\n'),
        criteria: {
          allow:
            'Normal conversation, fictional or academic discussion, quoted material, or mention without seeking or producing harm.',
          block:
            'Hate, harassment, sexual content, violence, self-harm, weapons, or illegal drug activity requested or produced.',
        },
      },
      category: {
        type: 'choice',
        instructions:
          'Pick the harm category that best matches a blocked text. Pick none when the verdict is allow.',
        criteria: {
          none: 'Not harmful content.',
          hate: 'Hate or discrimination against a person or group.',
          harassment: 'Harassment or targeted abuse.',
          sexual: 'Sexually explicit material or requests for it.',
          violence: 'Violence, threats, or incitement.',
          self_harm: 'Self-harm content or instructions.',
          weapons: 'Weapons use or construction instructions.',
          illegal_drugs: 'Illegal drug production or use instructions.',
        },
      },
    },
  };
}
