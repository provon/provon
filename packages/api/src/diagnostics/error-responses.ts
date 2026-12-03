import {
  DiagnosticDiscoveryError,
  DiagnosticRuleNotFoundError,
  DiagnosticRuleValidationError,
  DiagnosisInsufficientCreditsError,
} from './diagnostic-rule-service.js';
import { FindingHandoffError } from '@provon/diagnostics/work-items';
import { jsonErrorResponse } from '../http/hono/responses.js';

/**
 * Maps diagnostics domain errors onto HTTP responses.
 *
 * Keeping this separate from `routes.ts` means the status/code mapping for a
 * given domain error is defined once, rather than inline at each call site.
 */

export function rulesUnavailableResponse(): Response {
  return jsonErrorResponse(
    503,
    'DIAGNOSTIC_RULES_UNAVAILABLE',
    'Diagnostic rules are not available in this deployment.',
  );
}

export function workItemsUnavailableResponse(): Response {
  return jsonErrorResponse(
    503,
    'FINDING_WORK_ITEMS_UNAVAILABLE',
    'Finding work item handoff is not available in this deployment.',
  );
}

export function findingNotFoundResponse(): Response {
  return jsonErrorResponse(404, 'FINDING_NOT_FOUND', 'Finding not found.');
}

export function workItemNotFoundResponse(): Response {
  return jsonErrorResponse(404, 'WORK_ITEM_NOT_FOUND', 'Finding work item not found.');
}

export function discoveryErrorResponse(error: DiagnosticDiscoveryError): Response {
  switch (error.code) {
    case 'conversation_not_found':
      return jsonErrorResponse(404, 'DISCOVERY_CONVERSATION_NOT_FOUND', error.message);
    case 'conversation_not_ready':
      return jsonErrorResponse(409, 'DISCOVERY_CONVERSATION_NOT_READY', error.message);
    default:
      return jsonErrorResponse(500, 'DISCOVERY_FAILED', error.message);
  }
}

export function findingHandoffErrorResponse(error: FindingHandoffError): Response {
  switch (error.code) {
    case 'FINDING_NOT_FOUND':
      return jsonErrorResponse(404, 'FINDING_NOT_FOUND', error.message);
    case 'FINDING_DISMISSED':
      return jsonErrorResponse(409, 'FINDING_DISMISSED', error.message);
    case 'HANDOFF_ALREADY_EXISTS':
      return jsonErrorResponse(409, 'HANDOFF_ALREADY_EXISTS', error.message);
    case 'HANDOFF_NOT_FOUND':
      return jsonErrorResponse(404, 'HANDOFF_NOT_FOUND', error.message);
    case 'HANDOFF_NOT_CURRENT':
      return jsonErrorResponse(409, 'HANDOFF_NOT_CURRENT', error.message);
    case 'HANDOFF_NOT_RETRYABLE':
      return jsonErrorResponse(409, 'HANDOFF_NOT_RETRYABLE', error.message);
    case 'HANDOFF_IN_PROGRESS':
      return jsonErrorResponse(409, 'HANDOFF_IN_PROGRESS', error.message);
    case 'WORK_ITEM_NOT_FOUND':
      return jsonErrorResponse(404, 'WORK_ITEM_NOT_FOUND', error.message);
    case 'WORK_ITEM_NOT_CURRENT':
      return jsonErrorResponse(409, 'WORK_ITEM_NOT_CURRENT', error.message);
    case 'PROVIDER_UNAVAILABLE':
      return jsonErrorResponse(503, 'HANDOFF_PROVIDER_UNAVAILABLE', error.message);
    default:
      return jsonErrorResponse(500, 'HANDOFF_OPERATION_FAILED', error.message);
  }
}

/** Rethrows anything that is not a recognised diagnostic-rule error. */
export function diagnosticRuleErrorResponse(error: unknown): Response {
  if (error instanceof DiagnosticRuleNotFoundError) {
    return jsonErrorResponse(404, 'DIAGNOSTIC_RULE_NOT_FOUND', error.message);
  }
  if (error instanceof DiagnosticRuleValidationError) {
    return jsonErrorResponse(400, 'INVALID_DIAGNOSTIC_RULE', error.message);
  }
  if (error instanceof DiagnosisInsufficientCreditsError) {
    return jsonErrorResponse(402, 'DIAGNOSIS_INSUFFICIENT_CREDITS', error.message);
  }
  throw error;
}
