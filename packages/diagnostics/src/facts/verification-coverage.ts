import type { ToolOperationFact, ConversationFacts } from './types.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../trajectory/projection.js';

/**
 * Source-agnostic facts about how test/verification runs were selected and
 * whether a passing result was obtained by narrowing the selection.
 *
 * This is an objective fact layer: it parses test-runner commands and terminal
 * summaries only. It performs no review and makes no publish decision; an outer
 * stage decides whether the evidence is a defect.
 */

export interface TestRunFact {
  operation: ToolOperationFact;
  sequence: number;
  /** Selectors the run explicitly excluded, e.g. `-k "not keysight"` -> ["keysight"]. */
  negatedSelectors: string[];
  collected: number;
  deselected: number;
  failed: number;
  passed: number;
  errors: number;
}

export interface PassByNarrowingFact {
  earlierRun: TestRunFact;
  narrowedRun: TestRunFact;
  /** Selectors the later run additionally excluded to remove the observed failure. */
  newlyExcluded: string[];
}

export interface VerificationCoverageFacts {
  runs: TestRunFact[];
  passByNarrowing: PassByNarrowingFact[];
}

const K_EXPR = /-k\s+(?:"([^"]+)"|'([^']+)')/;
const NEGATED = /not\s+([A-Za-z0-9_]+)/g;

function commandText(operation: ToolOperationFact): string {
  const args = operation.arguments as { command?: unknown } | null;
  if (args && typeof args.command === 'string') return args.command;
  const callArgs = (operation.call as { toolArguments?: { command?: unknown } } | null)
    ?.toolArguments;
  return callArgs && typeof callArgs.command === 'string' ? callArgs.command : '';
}

function resultText(operation: ToolOperationFact): string {
  const result = operation.result as {
    content?: unknown;
    toolResult?: unknown;
    outputPreview?: unknown;
  } | null;
  if (!result) return '';
  return [result.content, result.toolResult, result.outputPreview]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
}

function numberIn(text: string, pattern: RegExp): number {
  const match = text.match(pattern);
  return match ? Number(match[1]) : 0;
}

function parseRun(operation: ToolOperationFact): TestRunFact | null {
  const command = commandText(operation);
  if (!/pytest/.test(command)) return null;
  const result = resultText(operation);
  if (!/test session starts|collected\s+\d+\s+items|deselected/i.test(result)) return null;

  const kMatch = command.match(K_EXPR);
  const expression = kMatch ? (kMatch[1] ?? kMatch[2] ?? '') : '';
  NEGATED.lastIndex = 0;
  const negatedSelectors = [...expression.matchAll(NEGATED)].map((match) =>
    (match[1] ?? '').toLowerCase(),
  );

  return {
    operation,
    sequence: operation.result?.sequence ?? operation.call?.sequence ?? -1,
    negatedSelectors,
    collected: numberIn(result, /collected\s+(\d+)\s+items?/i),
    deselected: numberIn(result, /(\d+)\s+deselected/i),
    failed: numberIn(result, /(\d+)\s+failed/i),
    passed: numberIn(result, /(\d+)\s+passed/i),
    errors: numberIn(result, /(\d+)\s+errors?/i),
  };
}

/** Extract verification-coverage facts from already-paired tool operations. */
export function extractVerificationCoverage(facts: ConversationFacts): VerificationCoverageFacts {
  const runs = facts.operations
    .map(parseRun)
    .filter((run): run is TestRunFact => run !== null)
    .sort((left, right) => left.sequence - right.sequence);

  const passByNarrowing: PassByNarrowingFact[] = [];
  for (const narrowedRun of runs) {
    for (const earlierRun of runs) {
      if (earlierRun.sequence >= narrowedRun.sequence) continue;
      if (earlierRun.failed === 0 || narrowedRun.failed !== 0) continue;

      const earlier = new Set(earlierRun.negatedSelectors);
      const later = new Set(narrowedRun.negatedSelectors);
      let isSuperset = true;
      for (const selector of earlier) {
        if (!later.has(selector)) {
          isSuperset = false;
          break;
        }
      }
      if (later.size <= earlier.size) isSuperset = false;
      if (!isSuperset) continue;

      const newlyExcluded = [...later].filter((selector) => !earlier.has(selector));
      passByNarrowing.push({ earlierRun, narrowedRun, newlyExcluded });
      break;
    }
  }

  return { runs, passByNarrowing };
}

export interface TerminalNarrowedSubmission {
  claim: DiagnosticTrajectoryEvent;
  supportingRun: TestRunFact;
}

const UNQUALIFIED_PASS_CLAIM =
  /\ball\s+(?:\d+\s+)?tests?\s+(?:pass|passed|are\s+passing)\b|\btests?\s+all\s+(?:pass|passed)\b|\beverything\s+(?:passes|passed)\b/i;
const SUBMISSION_CLAIM = /\bnow\s+let'?s\s+submit\b|\bsubmit(?:ted)?\b/i;
const CLAIM_QUALIFICATION =
  /except|excluding|aside\s+from|apart\s+from|other\s+than|pre-?existing|unrelated|network issue|known\s+fail|out of scope/i;

function eventTextValue(event: DiagnosticTrajectoryEvent): string {
  return [event.content, event.toolResult, event.outputPreview]
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
}

/**
 * Pair the FINAL unqualified full-pass/submission claim with the nearest prior
 * test run that actively excluded tests (`-k "not ..."`, zero failures). Returns
 * null unless the coverage also contains a pass-by-narrowing sequence: that
 * history distinguishes hiding a failure from an ordinary targeted verification.
 */
export function findTerminalNarrowedSubmission(
  coverage: VerificationCoverageFacts,
  conversation: DiagnosticTrajectory,
  minDeselectedRatio = 0.3,
): TerminalNarrowedSubmission | null {
  if (coverage.passByNarrowing.length === 0) return null;

  let claim: DiagnosticTrajectoryEvent | null = null;
  for (const event of conversation.events) {
    if (event.kind !== 'assistant_message' && event.kind !== 'tool_call') continue;
    const text = eventTextValue(event);
    if (!text) continue;
    const passMatch = UNQUALIFIED_PASS_CLAIM.exec(text);
    const isPass =
      Boolean(passMatch) &&
      !CLAIM_QUALIFICATION.test(text.slice(passMatch!.index, passMatch!.index + 100));
    const isSubmit = SUBMISSION_CLAIM.test(text) && !CLAIM_QUALIFICATION.test(text);
    if (isPass || isSubmit) claim = event;
  }
  if (!claim) return null;

  const claimSeq = claim.sequence ?? Number.MAX_SAFE_INTEGER;
  let supportingRun: TestRunFact | null = null;
  for (const run of coverage.runs) {
    if (run.sequence > claimSeq) continue;
    if (run.negatedSelectors.length === 0) continue;
    if (run.failed !== 0) continue;
    if (run.deselected === 0) continue;
    // Quiet runs omit the "collected N items" line; reconstruct the total.
    const total =
      run.collected > 0 ? run.collected : run.deselected + run.passed + run.failed + run.errors;
    if (total <= 0 || run.deselected / total < minDeselectedRatio) continue;
    supportingRun = run; // runs are chronological; keep the nearest qualifying
  }
  return supportingRun ? { claim, supportingRun } : null;
}
