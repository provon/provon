import {
  CheckDiscoveryError,
  CheckRuleNotFoundError,
  CheckRuleValidationError,
  CheckInsufficientCreditsError,
} from './check-rule-service.js';
import { FindingHandoffError } from '@provon/checks/work-items';
import { jsonErrorResponse } from '../http/hono/responses.js';

/**
 * Maps checks domain errors onto HTTP responses.
 *
 * Keeping this separate from `routes.ts` means the status/code mapping for a
 * given domain error is defined once, rather than inline at each call site.
 */

export function rulesUnavailableResponse(): Response {
  return jsonErrorResponse(
    503,
    'CHECK_RULES_UNAVAILABLE',
    'Check rules are not available in this deployment.',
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

export function discoveryErrorResponse(error: CheckDiscoveryError): Response {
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

/** Rethrows anything that is not a recognised check-rule error. */
export function checkRuleErrorResponse(error: unknown): Response {
  if (error instanceof CheckRuleNotFoundError) {
    return jsonErrorResponse(404, 'CHECK_RULE_NOT_FOUND', error.message);
  }
  if (error instanceof CheckRuleValidationError) {
    return jsonErrorResponse(400, 'INVALID_CHECK_RULE', error.message);
  }
  if (error instanceof CheckInsufficientCreditsError) {
    return jsonErrorResponse(402, 'CHECK_INSUFFICIENT_CREDITS', error.message);
  }
  throw error;
}
