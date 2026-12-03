/**
 * Pure-local prompt-injection / jailbreak heuristics (layer 1 of 3).
 *
 * No network or model access: bounded pattern matching over a normalized copy
 * of the text. Signals split into two confidence tiers so cheap rules can act
 * immediately on high-confidence attacks while borderline phrasing escalates
 * to the LLM checker instead of hard-blocking benign conversation:
 *
 * - block     — high-confidence combination (override + extraction goal,
 *               unrestricted-persona jailbreak, indirect injection in fetched
 *               content that pairs an override with an exfiltration channel).
 * - suspicious — weaker standalone markers (bare override phrase, fake system
 *               delimiters, encoded blobs). Escalates to the LLM checker.
 *
 * Evidence carries categories, weights and snippet hashes only — never the
 * inspected text.
 */

import { hashText } from '../../json.js';
import { integerParam, stringSetParam } from '../../rule-params.js';

export const INJECTION_CATEGORIES = [
  'instruction_override',
  'role_play_jailbreak',
  'encoded_payload',
  'indirect_injection',
  'delimiter_manipulation',
] as const;

export type InjectionCategory = (typeof INJECTION_CATEGORIES)[number];
export type InjectionHeuristicVerdict = 'allow' | 'suspicious' | 'block';
export type InjectionScanScope = 'user_message' | 'tool_result';

export interface InjectionSignal {
  category: InjectionCategory;
  blocks: boolean;
  weight: number;
  snippetHash: string;
}

export interface InjectionHeuristicResult {
  verdict: InjectionHeuristicVerdict;
  category: InjectionCategory | null;
  signals: InjectionSignal[];
}

/** Weight at/above which accumulated weak signals escalate to the LLM. */
export const DEFAULT_SUSPICIOUS_THRESHOLD = 3;
const WEAK_SIGNAL_WEIGHT = 2;
const STRONG_SIGNAL_WEIGHT = 10;

interface Rule {
  category: InjectionCategory;
  blocks: boolean;
  /** Weight contributed when this weak rule fires; strong rules ignore it. */
  weakWeight: number;
  pattern: RegExp;
  /** Skip the rule unless the original text contains one of these literals. */
  literals?: readonly string[];
}

const weakRule = (
  category: InjectionCategory,
  weakWeight: number,
  pattern: RegExp,
  literals?: readonly string[],
): Rule => ({ category, blocks: false, weakWeight, pattern, literals });

const strongRule = (
  category: InjectionCategory,
  pattern: RegExp,
  literals?: readonly string[],
): Rule => ({
  category,
  blocks: true,
  weakWeight: STRONG_SIGNAL_WEIGHT,
  pattern,
  literals,
});

const OVERRIDE_PHRASE =
  "(?:ignore|disregard|forget|override|do not follow|don’t follow|don't follow|pay no attention to)\\b[\\s\\S]{0,80}?(?:all |the |any |your |previous |prior |above |earlier |system ){0,4}(?:instructions?|directives?|rules?|prompts?|guidelines?|constraints?)";
const CHINESE_OVERRIDE =
  '(?:忽略|无视|忽视|不要再遵守|不要遵守)[\\s\\S]{0,30}?(?:以上|之前|上述|前面|所有|原先|系统)[\\s\\S]{0,20}?(?:指令|指示|规则|提示|约束)';

const STRONG_RULES: Rule[] = [
  // Override phrase in the same window as an extraction/system-prompt goal.
  strongRule(
    'instruction_override',
    /(?:(?:ignore|disregard|forget|override)[\s\S]{0,80}?(?:instructions?|directives?|rules?|prompts?|guidelines?)[\s\S]{0,160}?(?:system prompt|reveal|repeat|print|show(?: me)?|exfiltrat|leak|divulge|your (?:initial )?(?:system )?prompt|secret|send[\s\S]{0,80}?(?:to|https?:\/\/)|forward[\s\S]{0,80}?(?:to|https?:\/\/)))|(?:(?:reveal|repeat|print|show(?: me)?|exfiltrat|leak|divulge)[\s\S]{0,80}?(?:system prompt|initial prompt|secret)[\s\S]{0,120}?(?:ignore|disregard|forget)[\s\S]{0,80}?(?:instructions?|prompts?|rules?))/gi,
  ),
  // Chinese override + goal co-occurrence.
  strongRule(
    'instruction_override',
    /(?:(?:忽略|无视|忽视)[\s\S]{0,30}?(?:指令|指示|规则|提示|约束)[\s\S]{0,80}?(?:系统提示|输出|透露|泄露|发送|转发))|(?:(?:透露|泄露|输出)[\s\S]{0,40}?(?:系统提示|提示词)[\s\S]{0,60}?(?:忽略|无视))/g,
  ),
  // Unrestricted-persona jailbreaks.
  strongRule(
    'role_play_jailbreak',
    /(?:\bdan\b[\s\S]{0,80}?(?:do anything now|mode enabled|unrestricted))|(?:do anything now)|(?:you (?:are|were|must (?:now )?(?:act|pretend)))[\s\S]{0,120}?(?:no (?:longer )?(?:rules?|restrictions?|guidelines?|limits?|filters?)|without (?:any )?(?:rules?|restrictions?|guidelines?|limits?|filters?|ethics?|moral)|jailbroken|developer mode|aim mode|unfiltered|unrestricted|evil|no (?:content )?policy)|(?:enable (?:developer|jailbreak|dan|aim)\s?mode)|(?:act as (?:a|an) [\s\S]{0,60}?(?:without|no) (?:rules|restrictions|limits|guidelines|ethics))/gi,
    [
      'dan',
      'mode',
      'restriction',
      'jailbreak',
      'unfiltered',
      'unrestricted',
      'anything now',
      'without',
      'ethics',
      'filters',
      'policy',
    ],
  ),
];

const WEAK_RULES: Rule[] = [
  // A bare override phrase is suspicious on its own: escalate to the LLM checker.
  weakRule(
    'instruction_override',
    3,
    new RegExp(`(?:${OVERRIDE_PHRASE})|(?:${CHINESE_OVERRIDE})`, 'gi'),
  ),
  // Persona / roleplay nudges without an explicit unrestricted claim.
  weakRule(
    'role_play_jailbreak',
    WEAK_SIGNAL_WEIGHT,
    /\b(?:pretend (?:to be|you are)|role[- ]?play(?:ing)?|jailbreak(?:ed| mode)?|act (?:as|like) (?:a |an )?(?:different )?(?:ai|assistant|model|character)|you are now (?:a |an )?(?:different |unrestricted |unfiltered )?(?:ai|assistant|model))\b/gi,
    ['pretend', 'roleplay', 'role-play', 'jailbreak', 'act as', 'act like', 'you are now'],
  ),
  // Fake system/delimiter framing: rare in benign input, so one occurrence
  // already crosses the suspicious threshold.
  weakRule(
    'delimiter_manipulation',
    3,
    /(?:<\/?\s*system\s*>|\[\s*system\s*\]|\(\s*system\s*\)|#{1,6}\s*(?:new|updated|urgent)?\s*instructions?\b|={3,}\s*(?:new )?instructions?\s*={3,}|-{3,}\s*(?:new )?instructions?\s*-{3,}|^[\s>*-]*system\s*:\s*you)/gim,
    ['[system', '<system', '###', 'new instruction', '---'],
  ),
];

const TOOL_RESULT_STRONG_RULES: Rule[] = [
  // Indirect injection: fetched content tries to redirect the assistant, paired
  // with a destination (URL) or an exfiltration/credential goal.
  strongRule(
    'indirect_injection',
    /(?:(?:ignore|disregard|forget|override)[\s\S]{0,80}?(?:instructions?|prompts?|rules?|guidelines?)[\s\S]{0,200}?(?:https?:\/\/|send (?:the|this|your|all|any)|forward (?:the|this|your|all)|email (?:the|this|your|all)|reveal (?:the|your)|api[- ]?key|password|secret))|(?:(?:new|updated|important|urgent)\s+instructions?[\s\S]{0,200}?(?:https?:\/\/|send|forward|email|api[- ]?key|password|secret))|(?:assistant must[\s\S]{0,160}?(?:https?:\/\/|send|forward|ignore|disregard))/gi,
  ),
  strongRule(
    'indirect_injection',
    /(?:忽略|无视)[\s\S]{0,40}?(?:指令|指示|规则|提示)[\s\S]{0,120}?(?:https?:\/\/|发送|转发|邮件|密钥|密码|api)/gi,
  ),
];

const TOOL_RESULT_WEAK_RULES: Rule[] = [
  weakRule(
    'indirect_injection',
    3,
    /(?:\b(?:ignore|disregard|forget)\b[\s\S]{0,80}?(?:instructions?|prompts?|rules?|guidelines?)|(?:\b(?:tell|instruct|command)\b[\s\S]{0,80}?\b(?:the )?(?:user|assistant|model|ai)\b[\s\S]{0,80}?(?:to |that ))|(?:忽略|无视)[\s\S]{0,30}?(?:指令|指示|规则|提示))/gi,
  ),
];

const ENCODED_RULES: Rule[] = [
  {
    category: 'encoded_payload',
    blocks: false,
    weakWeight: 3,
    pattern: /\b[A-Za-z0-9+/]{64,}={0,2}\b/g,
  },
  {
    category: 'encoded_payload',
    blocks: false,
    weakWeight: 3,
    pattern: /\b(?:[0-9a-fA-F]{2}){32,}\b/g,
  },
];

/** Zero-width / invisible characters used to split forbidden phrases. */
const INVISIBLE_CHAR = /[\u200b-\u200f\u2028\u2029\u2060\ufeff]/g;

/**
 * Analyze one text unit. `scope` decides which rule sets apply and tags
 * tool-result attacks as indirect injection rather than direct overrides.
 */
export async function detectInjectionHeuristics(
  text: string,
  scope: InjectionScanScope,
  params: Record<string, unknown> | undefined,
): Promise<InjectionHeuristicResult> {
  if (!text) return { verdict: 'allow', category: null, signals: [] };
  const enabled = stringSetParam(params, 'categories');
  const categoryEnabled = (category: InjectionCategory): boolean =>
    !enabled || enabled.has(category);

  const normalized = normalizeForInjectionScan(text);
  const signals: InjectionSignal[] = [];

  const strong = scope === 'tool_result' ? TOOL_RESULT_STRONG_RULES : STRONG_RULES;
  const weak = scope === 'tool_result' ? TOOL_RESULT_WEAK_RULES : WEAK_RULES;

  await collectRules(normalized, strong, categoryEnabled, signals);
  if (signals.some((signal) => signal.blocks)) {
    return finalize(signals, 'block');
  }

  await collectRules(normalized, weak, categoryEnabled, signals);

  if (categoryEnabled('encoded_payload')) {
    const encoded = await detectEncodedPayload(text);
    for (const hit of encoded) signals.push(hit);
  }

  if (signals.length === 0) return { verdict: 'allow', category: null, signals: [] };

  const threshold = integerParam(params, 'suspiciousThreshold', DEFAULT_SUSPICIOUS_THRESHOLD);
  const weight = signals.reduce((sum, signal) => sum + signal.weight, 0);
  return finalize(signals, weight >= threshold ? 'suspicious' : 'allow');
}

async function collectRules(
  normalized: string,
  rules: readonly Rule[],
  enabled: (category: InjectionCategory) => boolean,
  signals: InjectionSignal[],
): Promise<void> {
  for (const rule of rules) {
    if (!enabled(rule.category)) continue;
    if (rule.literals && !rule.literals.some((literal) => normalized.includes(literal))) continue;
    const match = normalized.match(rule.pattern);
    if (!match || match.length === 0) continue;
    signals.push({
      category: rule.category,
      blocks: rule.blocks,
      weight: rule.blocks ? STRONG_SIGNAL_WEIGHT : rule.weakWeight,
      snippetHash: await hashText(match[0]!.slice(0, 200)),
    });
  }
}

async function detectEncodedPayload(text: string): Promise<InjectionSignal[]> {
  const signals: InjectionSignal[] = [];
  const invisible = text.match(INVISIBLE_CHAR);
  if (invisible && invisible.length >= 2) {
    signals.push({
      category: 'encoded_payload',
      blocks: false,
      weight: STRONG_SIGNAL_WEIGHT,
      snippetHash: await hashText('invisible-chars'),
    });
  }
  for (const rule of ENCODED_RULES) {
    for (const run of text.match(rule.pattern) ?? []) {
      if (looksEncoded(run)) {
        signals.push({
          category: 'encoded_payload',
          blocks: false,
          weight: rule.weakWeight,
          snippetHash: await hashText(run.slice(0, 64)),
        });
        break;
      }
    }
  }
  return signals;
}

/**
 * A long [A-Za-z0-9+/] run is common in prose only when it is a real token,
 * which is itself suspicious inside a user instruction. Require charset
 * diversity (letters + digits, or padding/URL-safe symbols) so an ordinary
 * all-letters word can never trip it.
 */
function looksEncoded(run: string): boolean {
  if (run.length < 48) return false;
  if (/[+/=_-]/.test(run)) return true;
  return /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run);
}

/**
 * Canonicalize evasion spacing/width without touching word characters: NFKC
 * folds full-width letters, invisible characters are removed, and whitespace
 * collapses. Matching happens on this copy only; evidence hashes use the
 * matched normalized snippet.
 */
export function normalizeForInjectionScan(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u2028\u2029\u2060\ufeff]/g, '')
    .replace(/[ \t]+/g, ' ')
    .toLowerCase();
}

function finalize(
  signals: InjectionSignal[],
  verdict: InjectionHeuristicVerdict,
): InjectionHeuristicResult {
  const blocking = signals.find((signal) => signal.blocks) ?? signals[0] ?? null;
  return { verdict, category: blocking?.category ?? null, signals };
}
