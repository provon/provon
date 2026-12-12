import { OrganizationMemberLimitError } from '@provon/tenancy/organization-settings';
import { UserAlreadyExistsError } from '@provon/auth/users/user-store';
import { WeakPasswordError } from '@provon/auth/credentials/password';
import { InvalidOrExpiredTokenError } from '@provon/auth/email-tokens/errors';
import {
  ProjectCapacityLimitError,
  WorkspaceNotFoundError,
  WorkspaceUrlIdConflictError,
  WorkspaceValidationError,
} from '@provon/tenancy/workspace-store';
import { ForbiddenError, UnauthorizedError } from '@provon/auth/resolver';
import { AuthEmailDeliveryUnavailableError } from '@provon/auth/email-tokens/delivery';
import { isOperationPolicyDeniedError } from './operation-policy.js';
import { jsonErrorResponse } from '../http/hono/responses.js';

export function workspaceErrorResponse(error: unknown): Response {
  if (error instanceof UserAlreadyExistsError) {
    return jsonErrorResponse(409, 'ACCOUNT_ALREADY_EXISTS', error.message);
  }
  if (error instanceof WorkspaceValidationError) {
    return jsonErrorResponse(400, 'INVALID_REQUEST', error.message);
  }
  if (error instanceof WeakPasswordError) {
    return jsonErrorResponse(400, 'WEAK_PASSWORD', error.message);
  }
  if (error instanceof InvalidOrExpiredTokenError) {
    return jsonErrorResponse(400, 'INVALID_OR_EXPIRED_TOKEN', error.message);
  }
  if (error instanceof WorkspaceUrlIdConflictError) {
    return jsonErrorResponse(409, 'URL_ID_CONFLICT', error.message);
  }
  if (error instanceof WorkspaceNotFoundError) {
    return jsonErrorResponse(404, 'WORKSPACE_NOT_FOUND', error.message);
  }
  if (isOperationPolicyDeniedError(error)) {
    return jsonErrorResponse(error.status, error.code, error.message, {
      ...(error.limit !== undefined ? { limit: error.limit } : {}),
    });
  }
  if (error instanceof OrganizationMemberLimitError) {
    return jsonErrorResponse(403, 'MEMBER_LIMIT_REACHED', error.message, { limit: error.limit });
  }
  if (error instanceof ProjectCapacityLimitError) {
    return jsonErrorResponse(403, 'LIMIT_EXCEEDED', error.message, { limit: error.limit });
  }
  if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
    return jsonErrorResponse(
      error.status,
      error.name === 'UnauthorizedError' ? 'UNAUTHORIZED' : 'FORBIDDEN',
      error.message,
    );
  }
  if (error instanceof AuthEmailDeliveryUnavailableError) {
    return jsonErrorResponse(error.httpStatus, error.code, error.message, {
      channel: error.channel,
    });
  }
  if (error instanceof SyntaxError) {
    return jsonErrorResponse(400, 'INVALID_JSON', 'Invalid JSON request body');
  }

  return jsonErrorResponse(500, 'INTERNAL', 'Internal Server Error');
}
