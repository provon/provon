import {
  optionalNullableStringField,
  requiredStringField,
  stringField,
} from '../session/request-parsing.js';

export function passwordRegisterInput(body: Record<string, unknown>): {
  email: string;
  name?: string | null;
  password: unknown;
} {
  const input: { email: string; name?: string | null; password: unknown } = {
    email: requiredStringField(body, 'email'),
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
