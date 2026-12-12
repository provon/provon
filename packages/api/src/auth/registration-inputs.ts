import { WorkspaceValidationError } from '@provon/tenancy/workspace-store';
import {
  optionalNullableStringField,
  requiredStringField,
  stringField,
} from '../session/request-parsing.js';

// Practical mailbox shape: local part, "@", and a dotted domain whose labels
// start/end alphanumerically. This rejects missing "@", bare domains, and
// leading/trailing/consecutive dots, while accepting normal addresses.
const DOMAIN_LABEL = '[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?';
const EMAIL_PATTERN = new RegExp(`^[A-Za-z0-9._%+-]+@${DOMAIN_LABEL}(?:\\.${DOMAIN_LABEL})+$`);

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

export function passwordRegisterInput(body: Record<string, unknown>): {
  email: string;
  name?: string | null;
  password: unknown;
} {
  const email = requiredStringField(body, 'email');
  if (!isValidEmail(email)) {
    throw new WorkspaceValidationError('email must be a valid email address');
  }
  const input: { email: string; name?: string | null; password: unknown } = {
    email,
    password: body.password,
  };
  const name = optionalNullableStringField(body, 'name');
  if (name !== undefined) input.name = name;
  return input;
}

export function passwordResetInput(body: Record<string, unknown>): {
  token: string;
  password: unknown;
  confirmPassword: unknown;
} {
  return {
    token: requiredStringField(body, 'token'),
    password: body.password,
    confirmPassword: body.confirmPassword,
  };
}

export function passwordResetRequestInput(body: Record<string, unknown>): { email: string } {
  return { email: requiredStringField(body, 'email') };
}

export function emailVerificationInput(body: Record<string, unknown>): { token: string } {
  return { token: stringField(body, 'token') };
}
